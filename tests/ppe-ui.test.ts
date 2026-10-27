import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { DEFAULT_EVALUATOR, EVALUATORS, QUESTION_PRESETS } from '../src/lib/visual-evaluation';

function loadPPEScript() {
	const source = readFileSync(new URL('../src/components/PPEMonitorDemo.astro', import.meta.url), 'utf8');
	return source.match(/<script is:inline>([\s\S]*?)<\/script>/)![1];
}

function createHarness({ detectorAvailable = false, fetchImpl }: { detectorAvailable?: boolean; fetchImpl: ReturnType<typeof vi.fn> }) {
	const handlers = new Map<string, Map<string, (event?: unknown) => unknown>>();
	const labels: string[] = [];
	const context = new Proxy({ fillText: (text: string) => labels.push(text), measureText: (text: string) => ({ width: text.length * 7 }) }, {
		get: (target, property) => property in target ? target[property as keyof typeof target] : () => {},
		set: () => true,
	});
	const elements = new Map<string, any>();
	const element = (selector: string): any => {
		if (!elements.has(selector)) {
			const node: any = {
				dataset: {}, value: '', textContent: '', innerHTML: '', hidden: false, disabled: false,
				classList: { add() {}, remove() {}, toggle() {} },
				width: 640, height: 360, videoWidth: 640, videoHeight: 360, readyState: 2,
				setAttribute(name: string, value: string) { node[name] = value; },
				getContext: () => context, getBoundingClientRect: () => ({ width: 640, height: 360 }),
				play: async () => {}, toBlob: (callback: (blob: Blob) => void) => callback(new Blob(['mock-frame'])),
				toDataURL: () => 'data:image/jpeg;base64,/9j/2Q==',
				querySelectorAll: () => [],
				addEventListener: (event: string, fn: (event?: unknown) => unknown) => {
					if (!handlers.has(selector)) handlers.set(selector, new Map());
					handlers.get(selector)!.set(event, fn);
				},
			};
			elements.set(selector, node);
		}
		return elements.get(selector);
	};
	element('[data-ppe-config]').textContent = JSON.stringify({ defaultEvaluator: DEFAULT_EVALUATOR, evaluators: EVALUATORS, presets: QUESTION_PRESETS });
	const root = { dataset: { detectorAvailable: String(detectorAvailable) }, querySelector: element, querySelectorAll: () => [] };
	const timers: Array<{ fn: () => unknown; delay: number }> = [];
	const setInterval = vi.fn().mockReturnValue(1);
	const setTimeout = vi.fn((fn: () => unknown, delay: number) => { timers.push({ fn, delay }); return timers.length; });
	runInNewContext(loadPPEScript(), {
		document: { querySelector: () => root, addEventListener() {} },
		window: {
			isSecureContext: true,
			__demoStatus: Promise.resolve({ demoMode: true, ppe: { continuousMs: 10000, maxPeople: 4 }, detect: { available: detectorAvailable } }),
			addEventListener() {}, setInterval, clearInterval() {}, setTimeout, clearTimeout() {}, localStorage: { getItem: () => null, setItem() {} },
		},
		navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
		location: { hostname: 'video.test' }, HTMLMediaElement: { HAVE_CURRENT_DATA: 2 },
		ResizeObserver: class { observe() {} }, performance, AbortController, fetch: fetchImpl,
	});
	return { element, handlers, labels, setInterval, setTimeout, timers };
}

it('defaults to Clef Flash and evaluates the frame through the structured JSON contract', async () => {
	const fetch = vi.fn().mockResolvedValue({
		ok: true,
		json: async () => ({ model: '@cf/cloudflare/clef-flash', inferenceMs: 1, people: [{ id: 'frame', status: 'clear', primary: { display: 'Hardhat', confidence: 0.9 }, answers: [{ display: 'Hardhat', confidence: 0.9, value: true, alert: false }] }] }),
	});
	const { element, handlers, setInterval } = createHarness({ fetchImpl: fetch });
	await Promise.resolve();
	await handlers.get('[data-start-button]')!.get('click')!();
	expect(element('[data-analyze-button]').disabled).toBe(false);
	expect(fetch).not.toHaveBeenCalled();
	expect(setInterval.mock.calls.map((call) => call[1])).toEqual([1000]);
	handlers.get('[data-analyze-button]')!.get('click')!();
	await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
	expect(fetch.mock.calls[0][0]).toBe('/api/ppe');
	const body = JSON.parse(fetch.mock.calls[0][1].body);
	expect(body).toMatchObject({ evaluator: 'clef-flash', questions: QUESTION_PRESETS.hardhat.questions, people: [{ id: 'frame' }] });
	expect(fetch.mock.calls.some(([url]) => String(url).includes('/api/detect'))).toBe(false);
});

it('keeps separate overlay labels for multiple tracked people', async () => {
	const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
		if (url === '/api/detect') {
			return { ok: true, json: async () => ({ detections: [
				{ label: 'person', score: 0.98, box: { xmin: 20, ymin: 50, xmax: 180, ymax: 340 } },
				{ label: 'person', score: 0.96, box: { xmin: 360, ymin: 45, xmax: 560, ymax: 340 } },
			] }) };
		}
		return { ok: true, json: async () => ({ inferenceMs: 2, people: [
			{ id: 'p1', status: 'clear', primary: { display: 'Hardhat', confidence: 0.94 }, answers: [{ display: 'Hardhat', confidence: 0.94, value: true, alert: false }, { display: 'Headwear: hardhat', confidence: 0.9, value: 'hardhat', alert: false }] },
			{ id: 'p2', status: 'alert', primary: { display: 'No hardhat', confidence: 0.92 }, answers: [{ display: 'No hardhat', confidence: 0.92, value: false, alert: true }] },
		] }) };
	});
	const { handlers, labels } = createHarness({ detectorAvailable: true, fetchImpl: fetch });
	await Promise.resolve();
	await handlers.get('[data-start-button]')!.get('click')!();
	await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/detect', expect.anything()));
	await vi.waitFor(() => expect(labels).toContain('#2 person'));
	await handlers.get('[data-analyze-button]')!.get('click')!();
	await vi.waitFor(() => expect(labels).toContain('#1 Hardhat 94% +1'));
	expect(labels).toContain('#2 No hardhat 92%');
	const evaluation = fetch.mock.calls.find(([url]) => url === '/api/ppe')!;
	expect(JSON.parse(String(evaluation[1]?.body)).people.map((person: { id: string }) => person.id)).toEqual(['p2', 'p1']);
});

it('schedules guarded continuous evaluation only after enabled', async () => {
	const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ people: [] }) });
	const { handlers, setTimeout, timers } = createHarness({ fetchImpl: fetch });
	await Promise.resolve();
	await handlers.get('[data-start-button]')!.get('click')!();
	expect(setTimeout).not.toHaveBeenCalled();
	handlers.get('[data-continuous-button]')!.get('click')!();
	expect(timers[0].delay).toBe(0);
	await timers[0].fn();
	expect(timers[1].delay).toBe(10000);
});
