import { describe, expect, it } from 'vitest';
import {
	QUESTION_PRESETS,
	buildClairicInput,
	buildClefInput,
	normalizeClairicAnswers,
	normalizeClefAnswers,
	normalizeVlmAnswers,
	summarizePerson,
	validateQuestions,
	type VisualQuestion,
} from '../src/lib/visual-evaluation';

const questions = validateQuestions([
	{ id: 'hardhat', label: 'Hardhat', type: 'noul', instructions: 'Is a hardhat worn?', criteria: { true: 'Worn', false: 'Not worn' }, alert: 'no' },
	{ id: 'headwear', label: 'Headwear', type: 'choice', instructions: 'What headwear?', criteria: { hardhat: 'Hardhat', baseball_cap: 'Cap', none: 'None' }, alert: ['none'] },
	{ id: 'risk', label: 'Risk', type: 'score', instructions: 'How risky?', criteria: ['Low', 'Medium', 'High'], alert: 2 },
]) as VisualQuestion[];

describe('visual evaluation contract', () => {
	it('validates editable question presets and rejects invalid alert references', () => {
		for (const preset of Object.values(QUESTION_PRESETS)) expect(validateQuestions(preset.questions)).toHaveLength(preset.questions.length);
		expect(() => validateQuestions([{ id: 'bad id', label: 'Bad', type: 'noul', instructions: 'Bad?', alert: 'no' }])).toThrow('invalid');
		expect(() => validateQuestions([{ id: 'kind', label: 'Kind', type: 'choice', instructions: 'Which?', criteria: { a: 'A', b: 'B' }, alert: ['c'] }])).toThrow('listed choices');
	});

	it('builds Clef requests without UI-only fields and normalizes probabilities', () => {
		const input = buildClefInput('clef-flash', questions, 'data:image/jpeg;base64,abc', 'p1');
		expect(input).toMatchObject({ model: 'clef-flash', images: ['data:image/jpeg;base64,abc'] });
		expect(input.questions.hardhat).toEqual({ type: 'noul', instructions: 'Is a hardhat worn?', criteria: { true: 'Worn', false: 'Not worn' } });
		expect(input.questions.headwear).not.toHaveProperty('alert');
		const answers = normalizeClefAnswers(questions, {
			answers: {
				hardhat: { type: 'noul', noul: 0.2 },
				headwear: { type: 'choice', choice: 'none', probabilities: { none: 0.8 }, confidence: 0.8 },
				risk: { type: 'score', score: 2.1, confidence: 0.7 },
			},
		});
		expect(answers.map((answer) => [answer.display, answer.alert])).toEqual([
			['No hardhat', true],
			['Headwear: none', true],
			['Risk: 2.0/2', true],
		]);
		expect(answers[0].confidence).toBeCloseTo(0.8);
		expect(summarizePerson(answers).status).toBe('alert');
	});

	it('maps typed questions to Clairic extraction fields and normalizes spans', () => {
		const input = buildClairicInput(questions, 'data:image/jpeg;base64,abc', 'p2');
		expect(input.state).toContain('ANSWER BLOCK hardhat\nhardhat__yes means Worn\nhardhat__no means Not worn\nEND hardhat');
		expect(input.state).toContain('ANSWER BLOCK headwear\nheadwear__hardhat means Hardhat');
		expect(input.fields.headwear.instructions).toContain('ANSWER BLOCK headwear only');
		expect(input.fields.risk).toEqual({ type: 'estimate', min: 0, max: 2, step: 1, instructions: 'How risky?' });
		const answers = normalizeClairicAnswers(questions, {
			answers: {
				hardhat: { type: 'text', value: 'hardhat__yes', confidence: 0.91 },
				headwear: { type: 'text', value: 'headwear__baseball_cap', confidence: 0.88 },
				risk: { type: 'estimate', value: 0, confidence: 0.75 },
			},
		});
		expect(answers.map((answer) => answer.value)).toEqual([true, 'baseball_cap', 0]);
		expect(summarizePerson(answers).status).toBe('clear');
		expect(normalizeClairicAnswers(questions, { answers: { headwear: { value: 'no' } } })[1].value).toBeNull();
	});

	it('normalizes legacy VLM JSON answers into the same shape', () => {
		const answers = normalizeVlmAnswers(questions, '```json\n{"answers":{"hardhat":{"value":false,"confidence":0.6},"headwear":{"value":"none"},"risk":{"value":1}}}\n```');
		expect(answers.map((answer) => answer.value)).toEqual([false, 'none', 1]);
		expect(answers[0].confidence).toBe(0.6);
	});
});
