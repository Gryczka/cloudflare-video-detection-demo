/**
 * Public-demo admission for the structured views (`/api/decide`,
 * `/api/extract`, `/api/extract-decide`).
 *
 * The route handlers stay runtime-agnostic and take an injectable AI runner.
 * This wrapper authenticates the browser session, applies the IP and session
 * rate limits, validates the frame before any provider work, reserves one
 * daily budget unit per actual Clef Flash or Clairic call, and records usage.
 */
import { env } from 'cloudflare:workers';
import { type AIRunner, isPlainObject, json } from './api-helpers.ts';
import { DEMO_LIMITS, demoBlockedMessage, type DemoBlockReason } from './demo-limits';
import { decodeImageDataUrl, ImageInputError, MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, readImage, readJson } from './image-input';
import { BudgetExhaustedError, checkDailyBudget, checkRateLimit, getSessionId, isDemoMode, recordUsage } from './usage';

export type StructuredEndpoint = 'decide' | 'extract' | 'extract-decide';
export type StructuredHandler = (input: { request: Request; url: URL }, runAI: AIRunner) => Promise<Response>;

/** One base64 frame plus a bounded schema. */
export const MAX_STRUCTURED_JSON_BYTES = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64 * 1024;

export async function guardStructured(
	endpoint: StructuredEndpoint,
	request: Request,
	url: URL,
	handler: StructuredHandler
): Promise<Response> {
	let headers: Record<string, string> | undefined;
	try {
		const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
		if (type !== 'application/json' && !type.startsWith('image/')) {
			return json({ error: 'Send an application/json or image/jpeg or image/png request body.' }, { status: 415 });
		}

		const { sessionId, setCookie } = await getSessionId(request);
		headers = setCookie ? { 'set-cookie': setCookie } : undefined;
		const demo = isDemoMode();
		if (demo && !(await checkRateLimit('structured', sessionId, request))) {
			recordUsage(request, endpoint, 'rate_limited');
			return blocked('demo_rate_limit', headers);
		}

		const { forwarded, bytes } = await validatedRequest(request, url, type, demo);

		let budgetExhausted = false;
		const models: string[] = [];
		const runAI: AIRunner = async (model, input) => {
			if (demo && !(await checkDailyBudget('structured'))) {
				budgetExhausted = true;
				throw new BudgetExhaustedError('Daily provider-call budget exhausted');
			}
			if (!env.AI) throw new Error('AI binding missing');
			models.push(model);
			return (env.AI.run as unknown as AIRunner).call(env.AI, model, input);
		};

		const started = Date.now();
		const response = await handler({ request: forwarded, url }, runAI);
		const model = models.join('+');
		if (budgetExhausted) {
			recordUsage(request, endpoint, 'daily_cap', { model });
			return blocked('demo_daily_cap', headers);
		}
		recordUsage(request, endpoint, response.ok ? 'success' : 'error', { inferenceMs: Date.now() - started, bytes, model });
		return withHeaders(response, headers);
	} catch (error) {
		if (error instanceof ImageInputError) return json({ error: error.message }, { status: error.status, headers });
		return json({ error: 'Demo configuration or image validation unavailable.' }, { status: 503, headers });
	}
}

async function validatedRequest(request: Request, url: URL, type: string, demo: boolean) {
	if (type.startsWith('image/')) {
		const image = await readImage(request);
		await inspectImage(image);
		return {
			forwarded: new Request(url, { method: 'POST', headers: { 'content-type': type }, body: image }),
			bytes: image.byteLength,
		};
	}

	const body = await readJson(request, MAX_STRUCTURED_JSON_BYTES);
	if (!isPlainObject(body)) throw new ImageInputError('JSON request body must be an object.');
	if (typeof body.image !== 'string') throw new ImageInputError('Send the frame as a JPEG or PNG data URL in `image`.');
	const image = decodeImageDataUrl(body.image);
	if (demo) {
		const { image: _image, ...schema } = body;
		if (new TextEncoder().encode(JSON.stringify(schema)).byteLength > DEMO_LIMITS.structured.maxSchemaBytes) {
			throw new ImageInputError(`Questions, fields and state exceed ${DEMO_LIMITS.structured.maxSchemaBytes / 1024} KiB in this open demo.`, 413);
		}
		if (typeof schema.state === 'string' && schema.state.length > DEMO_LIMITS.structured.maxStateChars) {
			throw new ImageInputError(`State exceeds ${DEMO_LIMITS.structured.maxStateChars} characters in this open demo.`, 413);
		}
	}
	await inspectImage(image.bytes.buffer as ArrayBuffer);
	return {
		forwarded: new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
		bytes: image.bytes.byteLength,
	};
}

async function inspectImage(bytes: ArrayBuffer) {
	if (!env.IMAGES) throw new Error('Images binding missing');
	const info = await env.IMAGES.info(new Response(bytes).body!);
	if (!('width' in info) || info.width * info.height > MAX_IMAGE_PIXELS) throw new ImageInputError('Invalid frame dimensions.', 413);
}

function blocked(reason: DemoBlockReason, headers?: HeadersInit) {
	return json({ error: demoBlockedMessage(reason), reason, demoLimit: true, selfHostUrl: env.SELF_HOST_URL }, { status: 429, headers });
}

function withHeaders(response: Response, headers?: Record<string, string>) {
	if (!headers) return response;
	const result = new Response(response.body, response);
	for (const [name, value] of Object.entries(headers)) result.headers.append(name, value);
	return result;
}
