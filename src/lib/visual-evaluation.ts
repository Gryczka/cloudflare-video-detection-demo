export type EvaluatorKey = 'clef-flash' | 'clef' | 'clairic' | 'llama' | 'llava' | 'gemma';
export type EvaluatorKind = 'clef' | 'clairic' | 'vlm';
export type QuestionType = 'noul' | 'choice' | 'score';
export type NoulAlert = 'yes' | 'no' | 'none';

export type VisualQuestion =
	| {
			id: string;
			label: string;
			type: 'noul';
			instructions: string;
			criteria?: { true?: string; false?: string };
			alert: NoulAlert;
	  }
	| {
			id: string;
			label: string;
			type: 'choice';
			instructions: string;
			criteria: Record<string, string>;
			alert: string[];
	  }
	| {
			id: string;
			label: string;
			type: 'score';
			instructions: string;
			criteria: string[];
			alert: number | null;
	  };

export type EvaluationAnswer = {
	questionId: string;
	label: string;
	type: QuestionType;
	value: boolean | string | number | null;
	display: string;
	confidence: number | null;
	alert: boolean;
	probabilities?: Record<string, number>;
};

export type PersonStatus = 'alert' | 'clear' | 'uncertain' | 'error';
export type PersonBox = { xmin: number; ymin: number; xmax: number; ymax: number };

export type PersonEvaluation = {
	id: string;
	box?: PersonBox;
	answers: EvaluationAnswer[];
	primary: EvaluationAnswer | null;
	status: PersonStatus;
	inferenceMs: number;
	error?: string;
	raw?: string;
};

export type EvaluatorInfo = {
	label: string;
	model: string;
	selector?: 'clef-flash' | 'clef' | 'clairic';
	kind: EvaluatorKind;
	badge: string;
	strength: string;
	tradeoff: string;
};

export const DEFAULT_EVALUATOR: EvaluatorKey = 'clef-flash';
export const MAX_QUESTIONS = 8;
export const QUESTION_ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;

export const EVALUATORS: Record<EvaluatorKey, EvaluatorInfo> = {
	'clef-flash': {
		label: 'Clef Flash',
		model: '@cf/cloudflare/clef-flash',
		selector: 'clef-flash',
		kind: 'clef',
		badge: 'Fast screen',
		strength: 'Best default for continuous, per-person checks with calibrated probabilities.',
		tradeoff: 'Switch to Clef for close calls, small details, or longer rubrics.',
	},
	clef: {
		label: 'Clef',
		model: '@cf/cloudflare/clef',
		selector: 'clef',
		kind: 'clef',
		badge: 'Deep verify',
		strength: 'Higher-capacity visual decisions for ambiguous headwear and multi-question rubrics.',
		tradeoff: 'Slower than Clef Flash; use it for verification or a slower continuous cadence.',
	},
	clairic: {
		label: 'Clairic',
		model: '@cf/cloudflare/clairic',
		selector: 'clairic',
		kind: 'clairic',
		badge: 'Exact labels',
		strength: 'Extracts one allowed answer per question for crisp labels and attributes.',
		tradeoff: 'Yes/no and choice answers are constrained spans, not native probability distributions.',
	},
	llama: {
		label: 'Llama Vision',
		model: '@cf/meta/llama-3.2-11b-vision-instruct',
		kind: 'vlm',
		badge: 'Legacy VLM',
		strength: 'General vision-language baseline for comparison.',
		tradeoff: 'Must generate JSON and may need a one-time license agreement.',
	},
	llava: {
		label: 'LLaVA',
		model: '@cf/llava-hf/llava-1.5-7b-hf',
		kind: 'vlm',
		badge: 'Legacy VLM',
		strength: 'Small open VLM baseline for visual question answering.',
		tradeoff: 'Less reliable JSON and lower visual reasoning quality.',
	},
	gemma: {
		label: 'Gemma 4',
		model: '@cf/google/gemma-4-26b-a4b-it',
		kind: 'vlm',
		badge: 'Legacy VLM',
		strength: 'General multimodal reasoning baseline.',
		tradeoff: 'Free-form generation is less constrained than Clef or Clairic.',
	},
};

export const QUESTION_PRESETS: Record<string, { label: string; questions: VisualQuestion[] }> = {
	hardhat: {
		label: 'Hardhat',
		questions: [
			{
				id: 'hardhat',
				label: 'Hardhat',
				type: 'noul',
				instructions: 'Is this person wearing a hardhat or protective safety helmet on their head?',
				criteria: {
					true: 'A hardhat or safety helmet is clearly worn on the head.',
					false: 'No hardhat is worn, it is hidden, or it is only being carried.',
				},
				alert: 'no',
			},
			{
				id: 'headwear',
				label: 'Headwear',
				type: 'choice',
				instructions: 'What is this person wearing on their head?',
				criteria: {
					hardhat: 'Hardhat or protective safety helmet',
					baseball_cap: 'Baseball cap or brimmed ball cap',
					other: 'Other headwear',
					none: 'No visible headwear',
				},
				alert: [],
			},
		],
	},
	'baseball-cap': {
		label: 'Baseball cap',
		questions: [
			{
				id: 'baseball_cap',
				label: 'Baseball cap',
				type: 'noul',
				instructions: 'Is this person wearing a baseball cap on their head?',
				criteria: {
					true: 'A baseball cap or brimmed ball cap is clearly worn on the head.',
					false: 'No baseball cap is worn, it is hidden, or another kind of headwear is worn.',
				},
				alert: 'no',
			},
			{
				id: 'headwear',
				label: 'Headwear',
				type: 'choice',
				instructions: 'What is this person wearing on their head?',
				criteria: {
					baseball_cap: 'Baseball cap or brimmed ball cap',
					hardhat: 'Hardhat or protective safety helmet',
					other: 'Other headwear',
					none: 'No visible headwear',
				},
				alert: [],
			},
		],
	},
	ppe: {
		label: 'Site PPE',
		questions: [
			{ id: 'hardhat', label: 'Hardhat', type: 'noul', instructions: 'Is this person wearing a hardhat or protective safety helmet?', alert: 'no' },
			{ id: 'hi_vis', label: 'Hi-vis', type: 'noul', instructions: 'Is this person wearing a high-visibility vest, jacket, or shirt?', alert: 'no' },
			{ id: 'eye_protection', label: 'Eye protection', type: 'noul', instructions: 'Is this person wearing safety glasses or goggles?', alert: 'none' },
			{
				id: 'ppe_risk',
				label: 'PPE risk',
				type: 'score',
				instructions: "How concerning is this person's visible PPE for an active construction site?",
				criteria: ['No visible concern', 'Minor concern', 'Clear missing PPE', 'Severe safety concern'],
				alert: 2,
			},
		],
	},
	custom: {
		label: 'Custom',
		questions: [
			{ id: 'matches_condition', label: 'Condition', type: 'noul', instructions: 'Does this person match the condition you want to monitor?', alert: 'yes' },
		],
	},
};

export class VisualEvaluationInputError extends Error {
	constructor(message: string, public status = 400) {
		super(message);
	}
}

export function isEvaluatorKey(value: unknown): value is EvaluatorKey {
	return typeof value === 'string' && Object.hasOwn(EVALUATORS, value);
}

export function validateQuestions(value: unknown): VisualQuestion[] {
	if (!Array.isArray(value) || value.length < 1 || value.length > MAX_QUESTIONS) {
		throw new VisualEvaluationInputError(`Provide 1-${MAX_QUESTIONS} questions.`);
	}
	const ids = new Set<string>();
	return value.map((item, index) => {
		const question = record(item, `Question ${index + 1} must be an object.`);
		const id = stringValue(question.id, `Question ${index + 1} needs an id.`, 64);
		if (!QUESTION_ID_PATTERN.test(id)) throw new VisualEvaluationInputError(`Question id "${id}" is invalid.`);
		if (ids.has(id)) throw new VisualEvaluationInputError(`Question id "${id}" is duplicated.`);
		ids.add(id);
		const label = stringValue(question.label ?? id, `Question ${id} needs a label.`, 40);
		const instructions = stringValue(question.instructions, `Question ${id} needs instructions.`, 500);
		if (question.type === 'noul') {
			const criteria = question.criteria === undefined ? undefined : record(question.criteria, `Question ${id} criteria must be an object.`);
			const alert = question.alert ?? 'none';
			if (alert !== 'yes' && alert !== 'no' && alert !== 'none') throw new VisualEvaluationInputError(`Question ${id} has an invalid alert.`);
			const parsedCriteria = criteria
				? {
						...(criteria.true === undefined || criteria.true === '' ? {} : { true: stringValue(criteria.true, `Question ${id} yes criteria is invalid.`, 240) }),
						...(criteria.false === undefined || criteria.false === '' ? {} : { false: stringValue(criteria.false, `Question ${id} no criteria is invalid.`, 240) }),
					}
				: undefined;
			return { id, label, type: 'noul', instructions, ...(parsedCriteria && Object.keys(parsedCriteria).length ? { criteria: parsedCriteria } : {}), alert };
		}
		if (question.type === 'choice') {
			const rawCriteria = record(question.criteria, `Question ${id} needs choice options.`);
			const entries = Object.entries(rawCriteria);
			if (entries.length < 2 || entries.length > 12) throw new VisualEvaluationInputError(`Question ${id} needs 2-12 options.`);
			const criteria = Object.fromEntries(
				entries.map(([option, description]) => {
					if (!QUESTION_ID_PATTERN.test(option)) throw new VisualEvaluationInputError(`Option "${option}" in ${id} is invalid.`);
					return [option, stringValue(description, `Option ${option} in ${id} needs a description.`, 240)];
				})
			);
			const alert = Array.isArray(question.alert) ? question.alert : [];
			if (!alert.every((option) => typeof option === 'string' && Object.hasOwn(criteria, option))) {
				throw new VisualEvaluationInputError(`Question ${id} alert options must be listed choices.`);
			}
			return { id, label, type: 'choice', instructions, criteria, alert: [...new Set(alert as string[])] };
		}
		if (question.type === 'score') {
			if (!Array.isArray(question.criteria) || question.criteria.length < 2 || question.criteria.length > 10) {
				throw new VisualEvaluationInputError(`Question ${id} needs 2-10 score levels.`);
			}
			const criteria = question.criteria.map((level, levelIndex) => stringValue(level, `Level ${levelIndex} in ${id} is invalid.`, 240));
			const alert = question.alert === null || question.alert === undefined || question.alert === '' ? null : Number(question.alert);
			if (alert !== null && (!Number.isInteger(alert) || alert < 0 || alert >= criteria.length)) {
				throw new VisualEvaluationInputError(`Question ${id} alert level is invalid.`);
			}
			return { id, label, type: 'score', instructions, criteria, alert };
		}
		throw new VisualEvaluationInputError(`Question ${id} has an unsupported type.`);
	});
}

export function buildClefInput(selector: 'clef-flash' | 'clef', questions: VisualQuestion[], image: string, personId: string) {
	return {
		model: selector,
		state: personState(personId),
		images: [image],
		questions: Object.fromEntries(
			questions.map((question) => [
				question.id,
				question.type === 'noul'
					? { type: question.type, instructions: question.instructions, ...(question.criteria ? { criteria: question.criteria } : {}) }
					: { type: question.type, instructions: question.instructions, criteria: question.criteria },
			])
		),
	};
}

export function buildClairicInput(questions: VisualQuestion[], image: string, personId: string) {
	const blocks = questions.map((question) => {
		if (question.type === 'score') return `SCORE LEVELS ${question.id}\n${question.criteria.map((level, index) => `${index}: ${level}`).join('\n')}\nEND ${question.id}`;
		const options = question.type === 'noul'
			? [
					['yes', question.criteria?.true ?? 'Yes'],
					['no', question.criteria?.false ?? 'No'],
				]
			: Object.entries(question.criteria);
		return `ANSWER BLOCK ${question.id}\n${options.map(([option, description]) => `${clairicToken(question.id, option)} means ${description}`).join('\n')}\nEND ${question.id}`;
	});
	return {
		model: 'clairic',
		state: [personState(personId), ...blocks].join('\n\n'),
		images: [image],
		fields: Object.fromEntries(
			questions.map((question) => [
				question.id,
				question.type === 'score'
					? { type: 'estimate', min: 0, max: question.criteria.length - 1, step: 1, instructions: question.instructions }
					: {
							type: 'text',
							instructions: `${question.instructions} Copy exactly one token from ANSWER BLOCK ${question.id} only.`,
						},
			])
		),
	};
}

export function buildVlmPrompt(questions: VisualQuestion[], personId: string) {
	const questionSpec = questions.map((question) => ({
		id: question.id,
		type: question.type,
		instructions: question.instructions,
		...(question.type === 'noul' ? { allowed_values: [true, false] } : {}),
		...(question.type === 'choice' ? { allowed_values: Object.keys(question.criteria), meanings: question.criteria } : {}),
		...(question.type === 'score' ? { allowed_values: `integer from 0 to ${question.criteria.length - 1}`, levels: question.criteria } : {}),
	}));
	return `${personState(personId)}
Answer every question about only this person. Return VALID JSON only, without markdown, in this shape:
{"answers":{"question_id":{"value":true,"confidence":0.8}}}
Questions:
${JSON.stringify(questionSpec)}`;
}

export function normalizeClefAnswers(questions: VisualQuestion[], result: unknown): EvaluationAnswer[] {
	const answers = recordOrEmpty(recordOrEmpty(result).answers);
	return questions.map((question) => {
		const answer = recordOrEmpty(answers[question.id]);
		if (question.type === 'noul') {
			const probability = finiteNumber(answer.noul);
			return noulAnswer(question, probability === null ? null : probability >= 0.5, probability === null ? null : Math.max(probability, 1 - probability), probability);
		}
		if (question.type === 'choice') {
			const choice = typeof answer.choice === 'string' && Object.hasOwn(question.criteria, answer.choice) ? answer.choice : null;
			return choiceAnswer(question, choice, finiteNumber(answer.confidence), numberRecord(answer.probabilities));
		}
		return scoreAnswer(question, finiteNumber(answer.score), finiteNumber(answer.confidence), numberRecord(answer.probabilities));
	});
}

export function normalizeClairicAnswers(questions: VisualQuestion[], result: unknown): EvaluationAnswer[] {
	const answers = recordOrEmpty(recordOrEmpty(result).answers);
	return questions.map((question) => {
		const answer = recordOrEmpty(answers[question.id]);
		const pNull = finiteNumber(answer.p_null);
		const confidence = finiteNumber(answer.confidence) ?? (pNull === null ? null : 1 - pNull);
		if (question.type === 'noul') return noulAnswer(question, parseBoolean(stripClairicToken(question.id, answer.value)), confidence);
		if (question.type === 'choice') return choiceAnswer(question, matchOption(stripClairicToken(question.id, answer.value), Object.keys(question.criteria)), confidence);
		return scoreAnswer(question, finiteNumber(answer.value) ?? finiteNumber(answer.mean) ?? finiteNumber(answer.median), confidence);
	});
}

export function normalizeVlmAnswers(questions: VisualQuestion[], raw: string): EvaluationAnswer[] {
	const parsed = recordOrEmpty(parseJsonObject(raw));
	const answers = recordOrEmpty(parsed.answers ?? parsed);
	return questions.map((question) => {
		const answer = answers[question.id];
		const answerRecord = recordOrEmpty(answer);
		const value = answerRecord.value ?? answer;
		const confidence = clampProbability(finiteNumber(answerRecord.confidence));
		if (question.type === 'noul') return noulAnswer(question, parseBoolean(value), confidence);
		if (question.type === 'choice') return choiceAnswer(question, matchOption(value, Object.keys(question.criteria)), confidence);
		return scoreAnswer(question, finiteNumber(value), confidence);
	});
}

export function summarizePerson(answers: EvaluationAnswer[]) {
	const primary = answers[0] ?? null;
	const status: PersonStatus = answers.some((answer) => answer.alert)
		? 'alert'
		: answers.some((answer) => answer.value === null)
			? 'uncertain'
			: 'clear';
	return { primary, status };
}

function personState(personId: string) {
	return `The image is a crop from a live video frame. Evaluate only the main person centered in this crop (${personId}). Ignore other partially visible people and background objects.`;
}

function clairicToken(questionId: string, option: string) {
	return `${questionId}__${option}`;
}

function stripClairicToken(questionId: string, value: unknown) {
	if (typeof value !== 'string') return value;
	const prefix = `${questionId}__`;
	return value.startsWith(prefix) ? value.slice(prefix.length) : null;
}

function noulAnswer(question: Extract<VisualQuestion, { type: 'noul' }>, value: boolean | null, confidence: number | null, probability?: number | null): EvaluationAnswer {
	return {
		questionId: question.id,
		label: question.label,
		type: question.type,
		value,
		display: value === null ? `${question.label} uncertain` : value ? question.label : `No ${question.label.toLowerCase()}`,
		confidence: clampProbability(confidence),
		alert: value !== null && ((question.alert === 'yes' && value) || (question.alert === 'no' && !value)),
		...(probability === null || probability === undefined ? {} : { probabilities: { yes: probability, no: 1 - probability } }),
	};
}

function choiceAnswer(question: Extract<VisualQuestion, { type: 'choice' }>, value: string | null, confidence: number | null, probabilities?: Record<string, number>): EvaluationAnswer {
	return {
		questionId: question.id,
		label: question.label,
		type: question.type,
		value,
		display: value === null ? `${question.label} uncertain` : `${question.label}: ${value.replaceAll('_', ' ')}`,
		confidence: clampProbability(confidence),
		alert: value !== null && question.alert.includes(value),
		...(probabilities ? { probabilities } : {}),
	};
}

function scoreAnswer(question: Extract<VisualQuestion, { type: 'score' }>, value: number | null, confidence: number | null, probabilities?: Record<string, number>): EvaluationAnswer {
	const score = value === null ? null : Math.min(Math.max(value, 0), question.criteria.length - 1);
	return {
		questionId: question.id,
		label: question.label,
		type: question.type,
		value: score,
		display: score === null ? `${question.label} uncertain` : `${question.label}: ${score.toFixed(1)}/${question.criteria.length - 1}`,
		confidence: clampProbability(confidence),
		alert: score !== null && question.alert !== null && score >= question.alert,
		...(probabilities ? { probabilities } : {}),
	};
}

function parseBoolean(value: unknown): boolean | null {
	if (typeof value === 'boolean') return value;
	if (typeof value === 'number' && Number.isFinite(value)) return value >= 0.5;
	if (typeof value !== 'string') return null;
	const normalized = value.toLowerCase().replace(/[^a-z]+/g, ' ').trim();
	if (/^(yes|true|y)$/.test(normalized)) return true;
	if (/^(no|false|n)$/.test(normalized)) return false;
	if (/\byes\b/.test(normalized) && !/\bno\b/.test(normalized)) return true;
	if (/\bno\b/.test(normalized) && !/\byes\b/.test(normalized)) return false;
	return null;
}

function matchOption(value: unknown, options: string[]): string | null {
	if (typeof value !== 'string') return null;
	const normalize = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
	const normalized = normalize(value);
	return options.find((option) => normalize(option) === normalized) ?? options.find((option) => new RegExp(`\\b${escapeRegExp(normalize(option))}\\b`).test(normalized)) ?? null;
}

function parseJsonObject(raw: string): unknown {
	const cleaned = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
	const match = cleaned.match(/\{[\s\S]*\}/);
	if (!match) return {};
	try {
		return JSON.parse(match[0]);
	} catch {
		return {};
	}
}

function record(value: unknown, message: string): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new VisualEvaluationInputError(message);
	return value as Record<string, unknown>;
}

function recordOrEmpty(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function stringValue(value: unknown, message: string, maxLength: number): string {
	if (typeof value !== 'string') throw new VisualEvaluationInputError(message);
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > maxLength) throw new VisualEvaluationInputError(message);
	return trimmed;
}

function finiteNumber(value: unknown): number | null {
	const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
	return Number.isFinite(number) ? number : null;
}

function numberRecord(value: unknown): Record<string, number> | undefined {
	const entries = Object.entries(recordOrEmpty(value)).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]));
	return entries.length ? Object.fromEntries(entries) : undefined;
}

function clampProbability(value: number | null) {
	return value === null ? null : Math.min(Math.max(value, 0), 1);
}

function escapeRegExp(value: string) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
