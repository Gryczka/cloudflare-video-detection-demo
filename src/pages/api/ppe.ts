import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import {
	checkDailyBudget,
	BudgetExhaustedError,
	checkRateLimit,
	getSessionId,
	isDemoMode,
	recordUsage,
} from '../../lib/usage';
import { DEMO_LIMITS, demoBlockedMessage, type DemoBlockReason } from '../../lib/demo-limits';
import { decodeImageDataUrl, readImage, readJson, ImageInputError, MAX_IMAGE_PIXELS } from '../../lib/image-input';
import {
	DEFAULT_EVALUATOR,
	EVALUATORS,
	VisualEvaluationInputError,
	buildClairicInput,
	buildClefInput,
	buildVlmPrompt,
	isEvaluatorKey,
	normalizeClairicAnswers,
	normalizeClefAnswers,
	normalizeVlmAnswers,
	summarizePerson,
	validateQuestions,
	type EvaluatorKey,
	type PersonBox,
	type PersonEvaluation,
	type VisualQuestion,
} from '../../lib/visual-evaluation';

export const prerender = false;

type ModelKey = 'llama' | 'llava' | 'gemma';
type TargetKey = 'hardhat' | 'baseball-cap';
type PersonInput = { id: string; box?: PersonBox; image: ReturnType<typeof decodeImageDataUrl> };

type PPEAssessment = {
	person_count: number;
	persons: Array<{
		wearing_target: boolean;
		location: string;
	}>;
};

const MODELS: Record<ModelKey, string> = {
	llama: '@cf/meta/llama-3.2-11b-vision-instruct',
	llava: '@cf/llava-hf/llava-1.5-7b-hf',
	gemma: '@cf/google/gemma-4-26b-a4b-it',
};

const TARGETS: Record<TargetKey, { label: string; item: string; examples: string }> = {
	'hardhat': {
		label: 'hardhat',
		item: 'a hardhat or safety helmet',
		examples: 'construction hardhat, safety helmet, protective helmet',
	},
	'baseball-cap': {
		label: 'baseball cap',
		item: 'a baseball cap',
		examples: 'baseball cap, brimmed ball cap, casual cap',
	},
};

const systemPrompt = 'You are a construction safety vision assistant. Return only valid JSON.';
const makeUserPrompt = (target: (typeof TARGETS)[TargetKey]) => `Analyze this live video frame for headwear compliance.
Detect visible people and decide whether each person is wearing ${target.item}.
Return VALID JSON only, with no prose and no markdown fences, in exactly this shape:
{"person_count":0,"persons":[]}
If people are visible, populate persons with objects like:
{"wearing_target":true,"location":"left foreground"}
Use false when ${target.item} is not visible or cannot be confidently confirmed.
Valid positive examples include: ${target.examples}.
Do not count other headwear as compliant unless it clearly matches ${target.item}.`;

const json = (body: unknown, init?: ResponseInit) =>
	new Response(JSON.stringify(body), {
		...init,
		headers: {
			'content-type': 'application/json; charset=utf-8',
			'cache-control': 'no-store',
			...init?.headers,
		},
	});

const runAI = async (model: string, input: unknown, chargeBudget = true) => {
	if (chargeBudget && isDemoMode() && !(await checkDailyBudget('ppe'))) throw new BudgetExhaustedError('Daily provider-call budget exhausted');
	return (env.AI.run as unknown as (model: string, input: unknown) => Promise<unknown>)(model, input);
};

const blocked = (reason: DemoBlockReason, headers?: HeadersInit) =>
	json(
		{
			error: demoBlockedMessage(reason),
			reason,
			demoLimit: true,
			selfHostUrl: env.SELF_HOST_URL,
		},
		{ status: 429, headers }
	);

export const POST: APIRoute = async ({ request, url }) => {
	try {
	const contentType = request.headers.get('content-type') ?? '';
	const structured = contentType.split(';')[0].trim().toLowerCase() === 'application/json';
	if (!contentType.startsWith('image/') && !structured) {
		return json({ error: 'Send application/json person crops or a raw image/* request body.' }, { status: 415 });
	}

	const { sessionId, setCookie } = await getSessionId(request);
	const baseHeaders = setCookie ? { 'set-cookie': setCookie } : undefined;

	// Open-demo guardrails (bypassed entirely when PUBLIC_DEMO_MODE !== "true").
	// The PPE vision model is the most expensive path, so it has the tightest
	// per-session limit and its own daily budget.
	if (isDemoMode()) {
		if (!(await checkRateLimit('ppe', sessionId, request))) {
			recordUsage(request, 'ppe', 'rate_limited');
			return blocked('demo_rate_limit', baseHeaders);
		}
	}

	if (structured) return await evaluatePeople(request, baseHeaders);

	const requestedModel = url.searchParams.get('model') as ModelKey | null;
	if (requestedModel && !Object.hasOwn(MODELS, requestedModel)) return json({ error: 'Unknown model.' }, { status: 400 });
	const modelKey: ModelKey = requestedModel ?? 'llama';
	const requestedTarget = url.searchParams.get('target') as TargetKey | null;
	if (requestedTarget && !Object.hasOwn(TARGETS, requestedTarget)) return json({ error: 'Unknown target.' }, { status: 400 });
	const targetKey: TargetKey = requestedTarget ?? 'hardhat';
	const target = TARGETS[targetKey];
	const model = MODELS[modelKey];
	const image = await readImage(request);
	if (!env.IMAGES || !env.AI) throw new Error('Image/AI binding missing');
	const info = await env.IMAGES.info(new Response(image).body!);
	if (!('width' in info) || info.width * info.height > MAX_IMAGE_PIXELS) throw new ImageInputError('Invalid frame dimensions.', 413);

	if (image.byteLength === 0) {
		return json({ error: 'Image body is empty.' }, { status: 400, headers: baseHeaders });
	}

	const imageBytes = [...new Uint8Array(image)];
	const imageDataUrl = `data:${contentType};base64,${arrayBufferToBase64(image)}`;
	const started = Date.now();

	try {
		const rawResult = await runPPEModel(modelKey, model, imageBytes, imageDataUrl, makeUserPrompt(target));
		const raw = extractText(rawResult);
		const assessment = parseAssessment(raw);
		const inferenceMs = Date.now() - started;

		recordUsage(request, 'ppe', 'success', { inferenceMs, bytes: image.byteLength, model });

		return json(
			{
				assessment,
				raw,
				inferenceMs,
				bytes: image.byteLength,
				model,
				modelKey,
				targetKey,
				target: target.label,
			},
			{ headers: baseHeaders }
		);
	} catch (error) {
		if (error instanceof BudgetExhaustedError) return blocked('demo_daily_cap', baseHeaders);
		recordUsage(request, 'ppe', 'error', { model });
		return json(
			{
				error: error instanceof Error ? error.message : 'PPE assessment failed.',
				model,
				modelKey,
				targetKey,
			},
			{ status: 500, headers: baseHeaders }
		);
	}
	} catch (error) {
		if (error instanceof VisualEvaluationInputError) return json({ error: error.message }, { status: error.status });
		return json({ error: error instanceof ImageInputError ? error.message : 'Demo configuration or image validation unavailable.' }, { status: error instanceof ImageInputError ? error.status : 503 });
	}
};

async function evaluatePeople(request: Request, baseHeaders?: HeadersInit) {
	const body = await readJson(request);
	if (!body || typeof body !== 'object' || Array.isArray(body)) throw new VisualEvaluationInputError('Evaluation request must be an object.');
	const payload = body as Record<string, unknown>;
	const evaluator = payload.evaluator ?? DEFAULT_EVALUATOR;
	if (!isEvaluatorKey(evaluator)) throw new VisualEvaluationInputError('Unknown evaluator.');
	const questions = validateQuestions(payload.questions);
	const people = await validatePeople(payload.people);
	const info = EVALUATORS[evaluator];
	if (isDemoMode() && !(await checkDailyBudget('ppe', people.length))) {
		recordUsage(request, 'ppe', 'daily_cap', { model: info.model });
		return blocked('demo_daily_cap', baseHeaders);
	}

	const started = Date.now();
	const settled = await Promise.allSettled(people.map((person) => evaluatePerson(evaluator, questions, person)));
	const results: PersonEvaluation[] = settled.map((result, index) =>
		result.status === 'fulfilled'
			? result.value
			: {
					id: people[index].id,
					...(people[index].box ? { box: people[index].box } : {}),
					answers: [],
					primary: null,
					status: 'error',
					inferenceMs: 0,
					error: result.reason instanceof Error ? result.reason.message : 'Evaluation failed.',
				}
	);
	const inferenceMs = Date.now() - started;
	const bytes = people.reduce((total, person) => total + person.image.bytes.byteLength, 0);
	const failures = results.filter((result) => result.status === 'error').length;
	if (settled.some((result) => result.status === 'rejected' && result.reason instanceof BudgetExhaustedError)) return blocked('demo_daily_cap', baseHeaders);
	recordUsage(request, 'ppe', failures === results.length ? 'error' : 'success', { inferenceMs, bytes, model: info.model });
	return json(
		{ evaluator, model: info.model, inferenceMs, bytes, questions, people: results },
		{ status: failures === results.length ? 502 : 200, headers: baseHeaders }
	);
}

async function validatePeople(value: unknown): Promise<PersonInput[]> {
	const maxPeople = isDemoMode() ? DEMO_LIMITS.ppe.maxPeople : DEMO_LIMITS.ppe.selfHostMaxPeople;
	if (!Array.isArray(value) || value.length < 1 || value.length > maxPeople) throw new VisualEvaluationInputError(`Send 1-${maxPeople} person crops.`);
	if (!env.IMAGES || !env.AI) throw new Error('Image/AI binding missing');
	const ids = new Set<string>();
	const people: PersonInput[] = [];
	for (const [index, item] of value.entries()) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) throw new VisualEvaluationInputError(`Person ${index + 1} must be an object.`);
		const person = item as Record<string, unknown>;
		const id = typeof person.id === 'string' ? person.id.trim() : '';
		if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || ids.has(id)) throw new VisualEvaluationInputError(`Person ${index + 1} needs a unique id.`);
		ids.add(id);
		const image = decodeImageDataUrl(person.image);
		const info = await env.IMAGES.info(new Response(image.bytes.buffer as ArrayBuffer).body!);
		if (!('width' in info) || info.width * info.height > MAX_IMAGE_PIXELS) throw new ImageInputError('Invalid crop dimensions.', 413);
		people.push({ id, ...(person.box === undefined ? {} : { box: validateBox(person.box) }), image });
	}
	return people;
}

function validateBox(value: unknown): PersonBox {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new VisualEvaluationInputError('Person box must be an object.');
	const box = value as Record<string, unknown>;
	const parsed = Object.fromEntries(['xmin', 'ymin', 'xmax', 'ymax'].map((key) => [key, Number(box[key])])) as PersonBox;
	if (!Object.values(parsed).every(Number.isFinite) || parsed.xmax <= parsed.xmin || parsed.ymax <= parsed.ymin) {
		throw new VisualEvaluationInputError('Person box is invalid.');
	}
	return parsed;
}

async function evaluatePerson(evaluator: EvaluatorKey, questions: VisualQuestion[], person: PersonInput): Promise<PersonEvaluation> {
	const info = EVALUATORS[evaluator];
	const started = Date.now();
	let answers;
	let raw: string | undefined;
	if (info.kind === 'clef' && (info.selector === 'clef' || info.selector === 'clef-flash')) {
		answers = normalizeClefAnswers(questions, await runAI(info.model, buildClefInput(info.selector, questions, person.image.dataUrl, person.id), false));
	} else if (info.kind === 'clairic') {
		answers = normalizeClairicAnswers(questions, await runAI(info.model, buildClairicInput(questions, person.image.dataUrl, person.id), false));
	} else {
		const modelKey = evaluator as ModelKey;
		raw = extractText(await runPPEModel(modelKey, info.model, [...person.image.bytes], person.image.dataUrl, buildVlmPrompt(questions, person.id), false));
		answers = normalizeVlmAnswers(questions, raw);
	}
	const summary = summarizePerson(answers);
	return {
		id: person.id,
		...(person.box ? { box: person.box } : {}),
		answers,
		...summary,
		inferenceMs: Date.now() - started,
		...(raw ? { raw: raw.slice(0, 2000) } : {}),
	};
}

async function runPPEModel(
	modelKey: ModelKey,
	model: string,
	imageBytes: number[],
	imageDataUrl: string,
	userPrompt: string,
	chargeFirstAttempt = true
) {
	if (modelKey === 'llava') {
		return runAI(model, {
			image: imageBytes,
			prompt: `${systemPrompt}\n${userPrompt}`,
			max_tokens: 512,
		}, chargeFirstAttempt);
	}

	const input = {
		max_tokens: 512,
		messages: [
			{ role: 'system', content: systemPrompt },
			{ role: 'user', content: userPrompt },
		],
		image: imageDataUrl,
	};

	if (modelKey === 'llama') {
		try {
			return await runAI(model, input, chargeFirstAttempt);
		} catch (error) {
			if (!isLicenseAgreementError(error)) throw error;
			await runAI(model, { prompt: 'agree', max_tokens: 16 });
			return runAI(model, input);
		}
	}

	return runAI(model, input, chargeFirstAttempt);
}

function arrayBufferToBase64(buffer: ArrayBuffer) {
	let binary = '';
	const bytes = new Uint8Array(buffer);
	const chunkSize = 8192;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	}
	return btoa(binary);
}

function extractText(result: unknown): string {
	if (typeof result === 'string') return result;
	if (!result || typeof result !== 'object') return '';
	const record = result as Record<string, unknown>;
	for (const key of ['response', 'description', 'text', 'result']) {
		if (typeof record[key] === 'string') return record[key] as string;
		if (record[key] && typeof record[key] === 'object') return JSON.stringify(record[key]);
	}
	const choices = record.choices;
	if (Array.isArray(choices)) {
		const first = choices[0] as Record<string, unknown> | undefined;
		const message = first?.message as Record<string, unknown> | undefined;
		if (typeof message?.content === 'string') return message.content;
		if (typeof first?.text === 'string') return first.text;
	}
	return JSON.stringify(result);
}

function parseAssessment(raw: string): PPEAssessment | null {
	const cleaned = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
	const match = cleaned.match(/\{[\s\S]*\}/);
	if (!match) return null;

	try {
		const parsed = findAssessment(JSON.parse(match[0]));
		if (!parsed) return null;
		return {
			person_count: Math.max(0, Math.round(Number(parsed.person_count))),
			persons: parsed.persons.map((person) => ({
				wearing_target: Boolean(person.wearing_target),
				location: typeof person?.location === 'string' ? person.location : 'visible person',
			})),
		};
	} catch {
		return null;
	}
}

function findAssessment(value: unknown, depth = 0): PPEAssessment | null {
	if (depth > 5) return null;
	if (!value || typeof value !== 'object') return null;
	const record = value as Record<string, unknown>;

	if (Number.isFinite(record.person_count) && Array.isArray(record.persons)) {
		return { person_count: Number(record.person_count), persons: record.persons.slice(0, 50).map((value: unknown) => {
			const person = value && typeof value === 'object' ? value as Record<string, unknown> : {};
			return { wearing_target: Boolean(person.wearing_target ?? person.wearing_hardhat), location: typeof person.location === 'string' ? person.location.slice(0, 200) : 'visible person' };
		}) };
	}

	for (const key of ['response', 'assessment', 'result']) {
		const nested = findAssessment(record[key], depth + 1);
		if (nested) return nested;
	}

	return null;
}

function isLicenseAgreementError(error: unknown) {
	const message = String(error instanceof Error ? error.message : error).toLowerCase();
	return message.includes('agree') || message.includes('license') || message.includes('acceptable use');
}
