/**
 * Server-side helpers for the open-demo guardrails and usage analytics.
 *
 * Demo enforcement fails closed on missing bindings or invalid configuration.
 */
import { env } from 'cloudflare:workers';
import { DEMO_LIMITS } from './demo-limits';

/** Rate-limit and daily-budget classes. */
export type Quota = 'detect' | 'ppe' | 'structured';
/** Analytics label for one public route. */
export type Endpoint = 'detect' | 'ppe' | 'decide' | 'extract' | 'extract-decide';
export type Outcome = 'success' | 'error' | 'rate_limited' | 'daily_cap';
export class BudgetExhaustedError extends Error {}

const COOKIE_NAME = 'vdd_sid';

/** Demo mode is ON by default; only an explicit "false" turns it off. */
export function isDemoMode(): boolean {
	return (env.PUBLIC_DEMO_MODE as string) !== 'false';
}

/**
 * Read (or mint) the per-browser session id used as the rate-limit key.
 * Returns a `setCookie` string when a new id was generated so the caller can
 * attach it to the response.
 */
export async function getSessionId(request: Request): Promise<{ sessionId: string; setCookie?: string }> {
	if (!env.DEMO_SESSION_SECRET || env.DEMO_SESSION_SECRET.length < 32) throw new Error('Session signing is not configured');
	const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.DEMO_SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
	const cookie = request.headers.get('cookie') ?? '';
	const match = cookie.match(/(?:^|;\s*)vdd_sid=([^;]+)/);
	const token = match?.[1] ?? '';
	const [id, expiry, signature] = token.split('.');
	if (/^[0-9a-f-]{36}$/.test(id ?? '') && /^\d{13}$/.test(expiry ?? '') && Number(expiry) > Date.now() &&
		Number(expiry) <= Date.now() + 86400000 && /^[0-9a-f]{64}$/.test(signature ?? '')) {
		const bytes = Uint8Array.from(signature.match(/../g)!, (part) => parseInt(part, 16));
		if (await crypto.subtle.verify('HMAC', key, bytes, new TextEncoder().encode(`${id}.${expiry}`))) return { sessionId: id };
	}
	const sessionId = crypto.randomUUID();
	const payload = `${sessionId}.${Date.now() + 86400000}`;
	const signed = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)));
	const setCookie = `${COOKIE_NAME}=${payload}.${Array.from(signed, (b) => b.toString(16).padStart(2, '0')).join('')}; Path=/; Max-Age=86400; SameSite=Lax; Secure; HttpOnly`;
	return { sessionId, setCookie };
}

/** Per-session rate limit. Returns true when the request is allowed. */
export async function checkRateLimit(quota: Quota, sessionId: string, request: Request): Promise<boolean> {
	const limiter = quota === 'detect' ? env.RL_DETECT : quota === 'ppe' ? env.RL_PPE : env.RL_STRUCTURED;
	if (!limiter) throw new Error('Rate limiter missing');
	const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
	if (!(await limiter.limit({ key: `${quota}:ip:${ip}` })).success) return false;
	const { success } = await limiter.limit({ key: `${quota}:${sessionId}` });
	return success;
}

/**
 * Hard global daily budget cap. Funnels every inference through a single
 * BudgetCounter Durable Object instance so the per-UTC-day ceiling is exact and
 * global. Returns true when the request is within budget.
 */
export async function checkDailyBudget(quota: Quota, units = 1): Promise<boolean> {
	if (!env.BUDGET) throw new Error('Budget binding missing');
	const vars = env as unknown as Record<string, string | undefined>;
	const cap =
		quota === 'detect'
			? Number(vars.DEMO_DETECT_DAILY_CAP ?? DEMO_LIMITS.detect.dailyCap)
			: quota === 'ppe'
				? Number(vars.DEMO_PPE_DAILY_CAP ?? DEMO_LIMITS.ppe.dailyCap)
				: Number(vars.DEMO_STRUCTURED_DAILY_CAP ?? DEMO_LIMITS.structured.dailyCap);
	if (!Number.isSafeInteger(cap) || cap < 1 || !Number.isSafeInteger(units) || units < 1) throw new Error('Invalid budget configuration');

	const stub = env.BUDGET.get(env.BUDGET.idFromName('global'));
	const result = await stub.consume(quota, cap, units);
	return result.allowed;
}

/** Best-effort: write one Analytics Engine data point per inference. */
export function recordUsage(
	request: Request,
	endpoint: Endpoint,
	outcome: Outcome,
	opts: { inferenceMs?: number; bytes?: number; model?: string } = {}
): void {
	if (!env.ANALYTICS) return;
	const cf = (request as Request & { cf?: IncomingRequestCfProperties }).cf;
	try {
		env.ANALYTICS.writeDataPoint({
			indexes: [endpoint],
			blobs: [
				endpoint,
				String(cf?.country ?? 'XX'),
				String(cf?.colo ?? '??'),
				String(cf?.city ?? ''),
				opts.model ?? '',
				outcome,
			],
			doubles: [opts.inferenceMs ?? 0, opts.bytes ?? 0],
		});
	} catch {
		// Analytics is observability only — never fail a response because of it.
	}
}
