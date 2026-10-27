import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { isDemoMode } from '../../lib/usage';
import { DEMO_LIMITS, SELF_HOST_FALLBACK_URL } from '../../lib/demo-limits';
import { DETECTOR_STATUS } from '../../lib/detector-status';

export const prerender = false;

/**
 * Lightweight runtime config for the client. Because the demo pages are
 * statically prerendered, the browser reads this at load time to decide whether
 * to show the open-demo banner and whether the expensive PPE view should run as
 * a manual single-shot (demo) or a continuous loop (self-hosted / production).
 */
export const GET: APIRoute = () => {
	const demoMode = isDemoMode();
	return new Response(
		JSON.stringify({
			demoMode,
			selfHostUrl: env.SELF_HOST_URL ?? SELF_HOST_FALLBACK_URL,
			detect: {
				...DETECTOR_STATUS,
				sampleMs: DEMO_LIMITS.detect.sampleMs,
				perSessionPerMinute: DEMO_LIMITS.detect.perSessionPerMinute,
				dailyCap: DEMO_LIMITS.detect.dailyCap,
			},
			ppe: {
				manual: false,
				continuous: true,
				continuousMs: demoMode ? DEMO_LIMITS.ppe.continuousMs : DEMO_LIMITS.ppe.selfHostContinuousMs,
				maxPeople: demoMode ? DEMO_LIMITS.ppe.maxPeople : DEMO_LIMITS.ppe.selfHostMaxPeople,
				perSessionPerMinute: DEMO_LIMITS.ppe.perSessionPerMinute,
				dailyCap: DEMO_LIMITS.ppe.dailyCap,
			},
			structured: {
				sampleMs: demoMode ? DEMO_LIMITS.structured.sampleMs : null,
				perSessionPerMinute: DEMO_LIMITS.structured.perSessionPerMinute,
				dailyCap: DEMO_LIMITS.structured.dailyCap,
			},
		}),
		{
			headers: {
				'content-type': 'application/json; charset=utf-8',
				'cache-control': 'no-store',
			},
		}
	);
};
