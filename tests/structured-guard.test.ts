import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIContext } from 'astro';

const env = vi.hoisted(() => ({
	PUBLIC_DEMO_MODE: 'true',
	DEMO_SESSION_SECRET: 'test-only-key-32-characters-long-enough',
	DEMO_STRUCTURED_DAILY_CAP: '10000',
	SELF_HOST_URL: 'https://example.test/repo',
	RL_STRUCTURED: { limit: vi.fn() },
	BUDGET: { idFromName: vi.fn(), get: vi.fn() },
	AI: { run: vi.fn() },
	IMAGES: { info: vi.fn() },
	ANALYTICS: { writeDataPoint: vi.fn() },
}));
vi.mock('cloudflare:workers', () => ({ env }));

import { POST as decide } from '../src/pages/api/decide';
import { POST as extract } from '../src/pages/api/extract';
import { POST as extractDecide } from '../src/pages/api/extract-decide';
import { GET as demoStatus } from '../src/pages/api/demo-status';
import { DEMO_LIMITS } from '../src/lib/demo-limits';

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3xkAAAAASUVORK5CYII=';
const PNG = `data:image/png;base64,${PNG_BASE64}`;
const consume = vi.fn();

const call = (route: typeof decide, path: string, init: RequestInit) => {
	const request = new Request(`https://video.test${path}`, { method: 'POST', ...init });
	return route({ request, url: new URL(request.url) } as APIContext);
};
const postJson = (route: typeof decide, path: string, body: unknown) =>
	call(route, path, { headers: { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.1' }, body: JSON.stringify(body) });

describe('structured view admission', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		env.PUBLIC_DEMO_MODE = 'true';
		env.DEMO_SESSION_SECRET = 'test-only-key-32-characters-long-enough';
		env.RL_STRUCTURED.limit.mockResolvedValue({ success: true });
		consume.mockResolvedValue({ allowed: true });
		env.BUDGET.get.mockReturnValue({ consume });
		env.IMAGES.info.mockResolvedValue({ width: 1, height: 1, format: 'image/png' });
		env.AI.run.mockResolvedValue({ answers: {}, usage: { input_tokens: 10 } });
	});

	it('signs a session, applies IP and session limits, and reserves one unit per Clef Flash call', async () => {
		const response = await postJson(decide, '/api/decide', { image: PNG, preset: 'webcam' });
		expect(response.status).toBe(200);
		expect(response.headers.get('set-cookie')).toMatch(/^vdd_sid=.+HttpOnly/);
		expect(env.RL_STRUCTURED.limit).toHaveBeenNthCalledWith(1, { key: 'structured:ip:192.0.2.1' });
		expect(env.RL_STRUCTURED.limit.mock.calls[1][0].key).toMatch(/^structured:[0-9a-f-]{36}$/);
		expect(env.IMAGES.info).toHaveBeenCalledOnce();
		expect(consume).toHaveBeenCalledExactlyOnceWith('structured', 10000, 1);
		expect(env.AI.run).toHaveBeenCalledExactlyOnceWith('@cf/cloudflare/clef-flash', expect.objectContaining({ model: 'clef-flash', images: [PNG] }));
		expect(env.ANALYTICS.writeDataPoint).toHaveBeenCalledWith(expect.objectContaining({ indexes: ['decide'] }));
	});

	it('charges each Extract + Decide stage separately and stops at the daily cap', async () => {
		const skipped = await postJson(extractDecide, '/api/extract-decide', { image: PNG, recipe: 'drink' });
		expect(skipped.status).toBe(200);
		expect(consume).toHaveBeenCalledTimes(1);

		const gate = { answers: { drink_visible: { type: 'noul', noul: 0.9 }, drink_type: { type: 'choice', choice: 'water', probabilities: { water: 1 } }, label_readable: { type: 'noul', noul: 0 } } };
		const measure = { answers: { capacity_ml: { type: 'estimate', value: 600, median: 600 }, fill_pct: { type: 'estimate', value: 50, median: 50 } } };
		env.AI.run.mockReset().mockResolvedValueOnce(gate).mockResolvedValueOnce(measure);
		consume.mockClear();
		const measured = await postJson(extractDecide, '/api/extract-decide', { image: PNG, recipe: 'drink' });
		expect(measured.status).toBe(200);
		expect(await measured.json()).toMatchObject({ calls: 2 });
		expect(consume).toHaveBeenCalledTimes(2);
		expect(env.ANALYTICS.writeDataPoint).toHaveBeenLastCalledWith(expect.objectContaining({ blobs: expect.arrayContaining(['@cf/cloudflare/clef-flash+@cf/cloudflare/clairic']) }));

		env.AI.run.mockReset().mockResolvedValueOnce(gate);
		consume.mockResolvedValueOnce({ allowed: true }).mockResolvedValueOnce({ allowed: false });
		const capped = await postJson(extractDecide, '/api/extract-decide', { image: PNG, recipe: 'drink' });
		expect(capped.status).toBe(429);
		expect(await capped.json()).toMatchObject({ reason: 'demo_daily_cap', demoLimit: true, selfHostUrl: 'https://example.test/repo' });
		expect(env.AI.run).toHaveBeenCalledTimes(1);
	});

	it('rejects rate-limited requests before reading the body or calling providers', async () => {
		env.RL_STRUCTURED.limit.mockResolvedValueOnce({ success: false });
		const response = await postJson(extract, '/api/extract', { image: PNG });
		expect(response.status).toBe(429);
		expect(await response.json()).toMatchObject({ reason: 'demo_rate_limit', demoLimit: true });
		expect(env.IMAGES.info).not.toHaveBeenCalled();
		expect(consume).not.toHaveBeenCalled();
		expect(env.AI.run).not.toHaveBeenCalled();
	});

	it('accepts only bounded JPEG or PNG frames', async () => {
		const cases: Array<[unknown, number]> = [
			[`data:image/webp;base64,${PNG_BASE64}`, 415],
			[PNG_BASE64, 415],
			[undefined, 400],
			[`data:image/png;base64,${'A'.repeat(Math.ceil((2 * 1024 * 1024) / 3) * 4 + 4)}`, 413],
		];
		for (const [image, status] of cases) {
			const response = await postJson(decide, '/api/decide', { image });
			expect(response.status, String(image).slice(0, 24)).toBe(status);
		}
		const webp = await call(extract, '/api/extract', { headers: { 'content-type': 'image/webp' }, body: new Uint8Array([1, 2, 3]) });
		expect(webp.status).toBe(415);
		expect(consume).not.toHaveBeenCalled();
		expect(env.AI.run).not.toHaveBeenCalled();
	});

	it('bounds custom schemas and state in the open demo only', async () => {
		const longState = 'x'.repeat(DEMO_LIMITS.structured.maxStateChars + 1);
		expect((await postJson(decide, '/api/decide', { image: PNG, state: longState })).status).toBe(413);
		const bigSchema = { image: PNG, preset: 'custom', questions: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`q${i}`, { type: 'noul', instructions: 'y'.repeat(400) }])) };
		expect((await postJson(decide, '/api/decide', bigSchema)).status).toBe(413);
		expect(env.AI.run).not.toHaveBeenCalled();

		env.PUBLIC_DEMO_MODE = 'false';
		expect((await postJson(decide, '/api/decide', { image: PNG, state: longState })).status).toBe(200);
		expect(env.RL_STRUCTURED.limit).toHaveBeenCalledTimes(4);
		expect(consume).not.toHaveBeenCalled();
	});

	it('validates raw image bodies before forwarding them to the handler', async () => {
		const bytes = Uint8Array.from(atob(PNG_BASE64), (char) => char.charCodeAt(0));
		const response = await call(extract, '/api/extract?preset=site', { headers: { 'content-type': 'image/png' }, body: bytes });
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ preset: 'site', bytes: bytes.byteLength });
		expect(env.IMAGES.info).toHaveBeenCalledOnce();
		expect(env.AI.run).toHaveBeenCalledExactlyOnceWith('@cf/cloudflare/clairic', expect.objectContaining({ images: [PNG] }));
	});

	it('fails closed without session signing and reports the public cadence', async () => {
		env.DEMO_SESSION_SECRET = '';
		expect((await postJson(decide, '/api/decide', { image: PNG })).status).toBe(503);
		expect(env.AI.run).not.toHaveBeenCalled();

		const status = await (await demoStatus({} as APIContext)).json();
		expect(status).toMatchObject({ structured: { sampleMs: 3000, perSessionPerMinute: 30, dailyCap: 10000 } });
		env.PUBLIC_DEMO_MODE = 'false';
		expect(await (await demoStatus({} as APIContext)).json()).toMatchObject({ structured: { sampleMs: null } });
	});
});
