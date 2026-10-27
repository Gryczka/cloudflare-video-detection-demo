import { beforeEach, describe, it, expect, vi } from 'vitest';
const env = vi.hoisted(() => ({ PUBLIC_DEMO_MODE: 'true', DEMO_SESSION_SECRET: 'test-only-key-32-characters-long-enough', RL_DETECT: { limit: vi.fn().mockResolvedValue({ success: true }) }, RL_PPE: { limit: vi.fn().mockResolvedValue({ success: true }) }, DEMO_DETECT_DAILY_CAP: '50000', DEMO_PPE_DAILY_CAP: '2000', BUDGET: { idFromName: vi.fn(), get: vi.fn() }, AI: { run: vi.fn() }, IMAGES: { info: vi.fn().mockResolvedValue({ width: 1, height: 1, format: 'image/png' }) } }));
vi.mock('cloudflare:workers', () => ({ env }));
import { getSessionId, checkDailyBudget, checkRateLimit } from '../src/lib/usage';
import { readImage } from '../src/lib/image-input';
import { POST as ppe } from '../src/pages/api/ppe';
import { ALL as detect, POST as detectPost } from '../src/pages/api/detect';
import { DETECTOR_STATUS } from '../src/lib/detector-status';
import { GET as demoStatus } from '../src/pages/api/demo-status';
import { runDailySpikeAlert, runMonthlyReport } from '../src/lib/reporting';
import type { APIContext } from 'astro';

describe('video cost admission', () => {
  beforeEach(() => vi.clearAllMocks());
  it('disables unsupported detection before any body, image, budget or provider work', async () => {
    const original = DETECTOR_STATUS.available;
    DETECTOR_STATUS.available = false;
    try {
    for (const method of ['POST', 'GET', 'HEAD', 'PUT']) {
      const request = new Request('https://video.test/api/detect', { method });
      const read = vi.spyOn(request, 'arrayBuffer');
      const response = await (method === 'POST' ? detectPost : detect)({ request } as APIContext);
      expect(response.status).toBe(503);
      if (method === 'HEAD') expect(await response.text()).toBe('');
      else expect(await response.json()).toMatchObject({ available: false, reason: 'unsupported_model', ppeUrl: '/ppe' });
      expect(read).not.toHaveBeenCalled();
    }
    expect(env.RL_DETECT.limit).not.toHaveBeenCalled();
    expect(env.BUDGET.get).not.toHaveBeenCalled();
    expect(env.IMAGES.info).not.toHaveBeenCalled();
    expect(env.AI.run).not.toHaveBeenCalled();
    const status = await demoStatus({} as APIContext);
    expect(await status.json()).toMatchObject({ detect: { available: false }, ppe: { manual: false, continuous: true, continuousMs: 10000, maxPeople: 4 } });
    } finally { DETECTOR_STATUS.available = original; }
  });
  it('evaluates multiple person crops independently with one budget unit per crop', async () => {
    const consume = vi.fn().mockResolvedValue({ allowed: true });
    env.BUDGET.get.mockReturnValue({ consume });
    env.AI.run
      .mockResolvedValueOnce({ answers: { hardhat: { type: 'noul', noul: 0.94 } } })
      .mockResolvedValueOnce({ answers: { hardhat: { type: 'noul', noul: 0.08 } } });
    const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3xkAAAAASUVORK5CYII=';
    const request = new Request('https://video.test/api/ppe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        evaluator: 'clef-flash',
        questions: [{ id: 'hardhat', label: 'Hardhat', type: 'noul', instructions: 'Is this person wearing a hardhat?', alert: 'no' }],
        people: [
          { id: 'p1', box: { xmin: 0, ymin: 0, xmax: 10, ymax: 20 }, image },
          { id: 'p2', box: { xmin: 20, ymin: 0, xmax: 30, ymax: 20 }, image },
        ],
      }),
    });
    const response = await ppe({ request, url: new URL(request.url) } as APIContext);
    const body = await response.json() as { people: Array<{ id: string; status: string; primary: { display: string } }> };
    expect(response.status).toBe(200);
    expect(consume).toHaveBeenCalledOnce();
    expect(consume).toHaveBeenCalledWith('ppe', 2000, 2);
    expect(env.AI.run).toHaveBeenCalledTimes(2);
    expect(env.AI.run.mock.calls[0]).toMatchObject(['@cf/cloudflare/clef-flash', { model: 'clef-flash', images: [image] }]);
    expect(body.people.map((person) => [person.id, person.status, person.primary.display])).toEqual([
      ['p1', 'clear', 'Hardhat'],
      ['p2', 'alert', 'No hardhat'],
    ]);
  });
  it('rejects too many public person crops before budget or provider work', async () => {
    const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3xkAAAAASUVORK5CYII=';
    const request = new Request('https://video.test/api/ppe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        evaluator: 'clef',
        questions: [{ id: 'hardhat', label: 'Hardhat', type: 'noul', instructions: 'Is this person wearing a hardhat?', alert: 'no' }],
        people: Array.from({ length: 5 }, (_, index) => ({ id: `p${index + 1}`, image })),
      }),
    });
    const response = await ppe({ request, url: new URL(request.url) } as APIContext);
    expect(response.status).toBe(400);
    expect(env.BUDGET.get).not.toHaveBeenCalled();
    expect(env.AI.run).not.toHaveBeenCalled();
  });
  it.each([
    ['llama', '@cf/meta/llama-3.2-11b-vision-instruct'],
    ['llava', '@cf/llava-hf/llava-1.5-7b-hf'],
    ['gemma', '@cf/google/gemma-4-26b-a4b-it'],
  ])('keeps legacy %s answers separate for multiple people', async (evaluator, model) => {
    const consume = vi.fn().mockResolvedValue({ allowed: true });
    env.BUDGET.get.mockReturnValue({ consume });
    env.AI.run
      .mockResolvedValueOnce({ response: '{"answers":{"hardhat":{"value":true,"confidence":0.91}}}' })
      .mockResolvedValueOnce({ response: '{"answers":{"hardhat":{"value":false,"confidence":0.87}}}' });
    const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3xkAAAAASUVORK5CYII=';
    const request = new Request('https://video.test/api/ppe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        evaluator,
        questions: [{ id: 'hardhat', label: 'Hardhat', type: 'noul', instructions: 'Is this person wearing a hardhat?', alert: 'no' }],
        people: [
          { id: 'p1', box: { xmin: 0, ymin: 0, xmax: 10, ymax: 20 }, image },
          { id: 'p2', box: { xmin: 20, ymin: 0, xmax: 30, ymax: 20 }, image },
        ],
      }),
    });
    const response = await ppe({ request, url: new URL(request.url) } as APIContext);
    const body = await response.json() as { model: string; people: Array<{ id: string; status: string; primary: { display: string; confidence: number } }> };
    expect(response.status).toBe(200);
    expect(body.model).toBe(model);
    expect(consume).toHaveBeenCalledOnce();
    expect(consume).toHaveBeenCalledWith('ppe', 2000, 2);
    expect(env.AI.run).toHaveBeenCalledTimes(2);
    expect(env.AI.run.mock.calls.map(([calledModel]) => calledModel)).toEqual([model, model]);
    expect(JSON.stringify(env.AI.run.mock.calls[0][1])).toContain('(p1)');
    expect(JSON.stringify(env.AI.run.mock.calls[1][1])).toContain('(p2)');
    expect(body.people.map((person) => [person.id, person.status, person.primary.display, person.primary.confidence])).toEqual([
      ['p1', 'clear', 'Hardhat', 0.91],
      ['p2', 'alert', 'No hardhat', 0.87],
    ]);
  });
  it('preserves legacy DETR with one budgeted attempt and no retries', async () => {
    const consume = vi.fn().mockResolvedValue({ allowed: true });
    env.BUDGET.get.mockReturnValue({ consume });
    env.AI.run.mockResolvedValueOnce([{ label: 'person', score: 0.95, box: { xmin: 0, ymin: 0, xmax: 1, ymax: 1 } }]);
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3xkAAAAASUVORK5CYII=', 'base64');
    const request = () => new Request('https://video.test/api/detect', { method: 'POST', headers: { 'content-type': 'image/png' }, body: image });
    expect((await detectPost({ request: request() } as APIContext)).status).toBe(200);
    expect(consume).toHaveBeenCalledTimes(1);
    expect(env.AI.run).toHaveBeenCalledTimes(1);
    expect(env.AI.run.mock.calls[0][0]).toBe('@cf/facebook/detr-resnet-50');
    env.AI.run.mockRejectedValueOnce(new Error('provider unavailable'));
    expect((await detectPost({ request: request() } as APIContext)).status).toBe(503);
    expect(env.AI.run).toHaveBeenCalledTimes(2);
    expect(consume).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['llama', '@cf/meta/llama-3.2-11b-vision-instruct'],
    ['llava', '@cf/llava-hf/llava-1.5-7b-hf'],
    ['gemma', '@cf/google/gemma-4-26b-a4b-it'],
  ])('keeps %s PPE functional without detector or optional reporting credentials', async (modelKey, model) => {
    const consume = vi.fn().mockResolvedValue({ allowed: true });
    env.BUDGET.get.mockReturnValue({ consume });
    env.AI.run.mockResolvedValueOnce({ response: '{"person_count":1,"persons":[{"wearing_target":true,"location":"center"}]}' });
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3xkAAAAASUVORK5CYII=', 'base64');
    const request = new Request(`https://video.test/api/ppe?model=${modelKey}`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: image });
    const response = await ppe({ request, url: new URL(request.url) } as APIContext);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ model, assessment: { person_count: 1 } });
    expect(env.AI.run).toHaveBeenCalledTimes(1);
    expect(env.AI.run.mock.calls[0]).toMatchObject([model, { max_tokens: 512 }]);
    expect(consume).toHaveBeenCalledTimes(1);
    expect(env.RL_DETECT.limit).not.toHaveBeenCalled();
    expect(env).not.toHaveProperty('AE_SQL_API_TOKEN');
  });
  it('skips optional reporting without network or email when its token is missing', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const email = { send: vi.fn() };
      const reportingEnv = { CF_ACCOUNT_ID: 'test-account', DAILY_SPIKE_THRESHOLD: '1', EMAIL: email } as unknown as Env;
      await runMonthlyReport(reportingEnv);
      await runDailySpikeAlert(reportingEnv);
      expect(fetch).not.toHaveBeenCalled();
      expect(email.send).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
      error.mockRestore();
    }
  });
  it('replaces forged cookies, verifies issued cookies, and also rate-limits the IP', async () => {
    const request = new Request('https://video.test', { headers: { cookie: 'vdd_sid=%E0%A4%A', 'cf-connecting-ip': '192.0.2.1' } });
    const issued = await getSessionId(request);
    const verified = await getSessionId(new Request('https://video.test', { headers: { cookie: issued.setCookie!.split(';')[0] } }));
    expect(verified.sessionId).toBe(issued.sessionId);
    expect(verified.setCookie).toBeUndefined();
    await checkRateLimit('detect', verified.sessionId, request);
    expect(env.RL_DETECT.limit).toHaveBeenCalledWith({ key: 'detect:ip:192.0.2.1' });
    const tampered = await getSessionId(new Request('https://video.test', { headers: { cookie: issued.setCookie!.split(';')[0].replace(issued.sessionId, crypto.randomUUID()) } }));
    expect(tampered.sessionId).not.toBe(issued.sessionId);
  });
  it('rejects invalid numeric caps before reaching the budget object', async () => {
    env.DEMO_DETECT_DAILY_CAP = 'NaN';
    await expect(checkDailyBudget('detect')).rejects.toThrow('configuration');
    expect(env.BUDGET.get).not.toHaveBeenCalled();
    env.DEMO_DETECT_DAILY_CAP = '50000';
  });
  it('cancels oversized chunked images and rejects fake images', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); }, cancel });
    await expect(readImage(new Request('https://video.test', { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body, duplex: 'half' } as RequestInit))).rejects.toThrow('2 MiB');
    expect(cancel).toHaveBeenCalled();
    await expect(readImage(new Request('https://video.test', { method: 'POST', headers: { 'content-type': 'image/png' }, body: 'not an image' }))).rejects.toThrow('dimensions');
  });
  it('charges license/retry fan-out and stops before the exhausted third provider call', async () => {
    const consume = vi.fn().mockResolvedValueOnce({ allowed: true }).mockResolvedValueOnce({ allowed: true }).mockResolvedValueOnce({ allowed: false });
    env.BUDGET.get.mockReturnValue({ consume });
    env.AI.run.mockRejectedValueOnce(new Error('license agreement required')).mockResolvedValueOnce({ response: 'accepted' });
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3xkAAAAASUVORK5CYII=', 'base64');
    const request = new Request('https://video.test/api/ppe', { method: 'POST', headers: { 'content-type': 'image/png' }, body: image });
    const response = await ppe({ request, url: new URL(request.url) } as APIContext);
    expect(response.status).toBe(429);
    expect(consume).toHaveBeenCalledTimes(3);
    expect(env.AI.run).toHaveBeenCalledTimes(2);
    expect(env.AI.run.mock.calls[0][1].max_tokens).toBe(512);
    expect(env.AI.run.mock.calls[1][1].max_tokens).toBe(16);
  });
});
