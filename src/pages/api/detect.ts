import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { checkDailyBudget, checkRateLimit, getSessionId, isDemoMode, recordUsage } from '../../lib/usage';
import { demoBlockedMessage, type DemoBlockReason } from '../../lib/demo-limits';
import { readImage, ImageInputError, MAX_IMAGE_PIXELS } from '../../lib/image-input';
import { DETECTOR_STATUS } from '../../lib/detector-status';

export const prerender = false;
const MODEL = DETECTOR_STATUS.model;
type Detection = { score: number; label: string; box: { xmin: number; ymin: number; xmax: number; ymax: number } };
function isDetection(value: unknown): value is Detection {
	if (!value || typeof value !== 'object') return false;
	const detection = value as Record<string, unknown>;
	const box = detection.box;
	return typeof detection.score === 'number' && Number.isFinite(detection.score) && typeof detection.label === 'string' &&
		!!box && typeof box === 'object' && ['xmin', 'ymin', 'xmax', 'ymax'].every((key) => typeof (box as Record<string, unknown>)[key] === 'number' && Number.isFinite((box as Record<string, unknown>)[key]));
}
const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), {
	...init, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...init?.headers },
});
const blocked = (reason: DemoBlockReason, headers?: HeadersInit) => json({ error: demoBlockedMessage(reason), reason, demoLimit: true, selfHostUrl: env.SELF_HOST_URL }, { status: 429, headers });

// Cheap explicit disabled fallback remains available if serving is later disproven.
export const ALL: APIRoute = ({ request }) => DETECTOR_STATUS.available
	? new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
	: new Response(request.method === 'HEAD' ? null : JSON.stringify({ ...DETECTOR_STATUS, reason: 'unsupported_model', error: 'Detector unsupported', ppeUrl: '/ppe' }), { status: 503, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const POST: APIRoute = async (context) => {
	if (!DETECTOR_STATUS.available) return ALL(context);
	const { request } = context;
	try {
		const contentType = request.headers.get('content-type') ?? '';
		if (!contentType.startsWith('image/')) return json({ error: 'Send a raw image/* request body.' }, { status: 415 });
		const { sessionId, setCookie } = await getSessionId(request);
		const baseHeaders = setCookie ? { 'set-cookie': setCookie } : undefined;
		if (isDemoMode() && !(await checkRateLimit('detect', sessionId, request))) {
			recordUsage(request, 'detect', 'rate_limited', { model: MODEL });
			return blocked('demo_rate_limit', baseHeaders);
		}
		const image = await readImage(request);
		if (!env.IMAGES || !env.AI) throw new Error('Image/AI binding missing');
		const info = await env.IMAGES.info(new Response(image).body!);
		if (!('width' in info) || info.width * info.height > MAX_IMAGE_PIXELS) throw new ImageInputError('Invalid frame dimensions.', 413);
		if (isDemoMode() && !(await checkDailyBudget('detect'))) return blocked('demo_daily_cap', baseHeaders);
		const started = Date.now();
		try {
			// Exactly one provider attempt, no retries or implicit model substitutions.
			const result: unknown = await env.AI.run(MODEL, { image: [...new Uint8Array(image)] });
			if (!Array.isArray(result) || !result.every(isDetection)) throw new Error('Invalid detector response');
			const detections: Detection[] = result.slice(0, 100);
			const inferenceMs = Date.now() - started;
			recordUsage(request, 'detect', 'success', { inferenceMs, bytes: image.byteLength, model: MODEL });
			return json({ detections, inferenceMs, bytes: image.byteLength, model: MODEL }, { headers: baseHeaders });
		} catch (error) {
			recordUsage(request, 'detect', 'error', { model: MODEL });
			return json({ error: error instanceof Error ? error.message : 'Detection failed.' }, { status: 503, headers: baseHeaders });
		}
	} catch (error) {
		return json({ error: error instanceof ImageInputError ? error.message : 'Demo configuration or image validation unavailable.' }, { status: error instanceof ImageInputError ? error.status : 503 });
	}
};
