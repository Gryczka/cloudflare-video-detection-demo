# Cloudflare Video Detection Demo

Astro + Cloudflare Workers demo for bounded live object detection, zone monitoring and per-person **Workers AI visual evaluation**. The browser samples device-camera frames, Workers AI finds people and objects, and structured vision models answer typed questions about each person.

It ships as an **open, rate-limited public demo** and a self-hostable starter. Safeguards remain enabled unless explicitly opted out.

> `@cf/facebook/detr-resnet-50` is no longer listed in the Workers AI model catalog. The detector is kept behind the same admission, image and budget guards, and the UI falls back to whole-frame evaluation if it stops responding.

![Live video object detection on Cloudflare Workers AI](docs/screenshots/demo.png)

- **Live demo:** https://video-detection.cloudflare.app/
- **Source:** https://github.com/Gryczka/cloudflare-video-detection-demo

## Demo views

| Route | View | Models |
| --- | --- | --- |
| `/` | Bounded live object detection | legacy `@cf/facebook/detr-resnet-50` |
| `/zone` | Browser-side person/zone events | guarded DETR + browser geometry |
| `/ppe` | Editable per-person visual evaluation | Clef Flash (default), Clef, Clairic, or legacy VLMs over DETR person crops |
| `/architecture` | Reference architecture + demo-limit disclosure | — |

The PPE view evaluates each detected person independently with:

| Evaluator | Model | Best use in this demo |
| --- | --- | --- |
| Clef Flash (default) | `@cf/cloudflare/clef-flash` | Fast, continuous screening with probability-based yes/no, choice, and score answers |
| Clef | `@cf/cloudflare/clef` | Slower, deeper verification for ambiguous crops or multi-question rubrics |
| Clairic | `@cf/cloudflare/clairic` | Constrained extraction of exact allowed labels from each image crop |
| Legacy VLMs | Llama Vision, LLaVA, Gemma 4 | Comparison baselines that must generate JSON |

The question editor supports yes/no, choice, and score questions. The first question drives the overlay label; every answer and confidence appears in the person-results list. Question sets are saved in browser `localStorage`.

Clef questions are sent natively. Clairic does not have native yes/no or choice field types, so the API puts an isolated answer block for each question in Clairic `state` and asks for one namespaced text span from that block. This prevents one field from extracting another question's `yes`/`no` answer. Score questions use bounded `estimate` fields.

## Open public demo & rate limits

The public configuration bounds provider work with signed, expiring sessions, IP and session rate limits, image validation and persistent daily attempt caps. A cutoff is a demo guardrail rather than a product limit. A cheap disabled fallback remains available if serving is later disproven.

| Guardrail | Demo default | Enforced by |
| --- | --- | --- |
| Object detection, per session | 90/minute + IP gate | `RL_DETECT` |
| Object detection, global | 50,000 attempts/day, no retries | `BudgetCounter` |
| Visual evaluation requests, per session | 6 / minute | Workers Rate Limiting binding (`RL_PPE`) |
| Visual evaluation provider attempts, global | 2,000 / UTC day, one per crop plus retries/license calls | `BudgetCounter` Durable Object |
| Person crops per evaluation | 4 public / 12 self-hosted | API validation before provider work |
| Image size | 2 MiB streamed / 2,073,600 pixels | API validation before provider work |
| Continuous cadence | 10s public / 3s self-hosted after each completed result | client scheduling + server limits |

`PUBLIC_DEMO_MODE` defaults to `"true"`. Setting it to `"false"` disables inference rate/daily quotas and raises the client cadence and person-crop cap; it does not disable signed sessions, image validation or an explicit unavailable-model fallback. Keep it true for the public garden.

## How it works

1. The browser starts `getUserMedia()` and renders the camera stream into a video element.
2. DETR returns person boxes, and the browser assigns stable IDs across frames using box overlap.
3. Analyze frame or continuous mode crops each visible person from the same captured frame and sends JSON to `/api/ppe` with the selected evaluator and edited questions.
4. The API authenticates the session, checks IP/browser rates, validates each crop and question, reserves one budget unit per crop, and evaluates crops independently.
5. The browser draws a separate label above each person's box and lists every answer in the side panel.
6. If the detector is unavailable, the full frame is evaluated as one target. Raw `image/*` requests to `/api/ppe` remain supported for the legacy aggregate API.

## Architecture & bindings

![Video Detection Cloudflare architecture](docs/architecture-tile-dark.png)

A single Worker (custom entrypoint `src/worker.ts`, which wraps Astro's `handle()`):

| Binding | Type | Purpose |
| --- | --- | --- |
| `AI` | Workers AI | Guarded DETR and PPE inference |
| `SESSION` | KV | Astro session storage (provisioned on first deploy) |
| `IMAGES` | Images | Bounded image metadata inspection; no public transformation API |
| `ASSETS` | Static assets | Serves the built Astro site |
| `RL_DETECT`, `RL_PPE` | Rate Limiting | Per-session demo rate limits |
| `BUDGET` | Durable Object (`BudgetCounter`) | Global per-UTC-day spend cap |
| `ANALYTICS` | Analytics Engine | One data point per inference (endpoint, country, colo, city, model, outcome, latency, bytes) |
| `EMAIL` | Email Service | Monthly + daily usage reports |

```
Browser (camera + canvas overlay)
    │  on-demand JPEG over HTTPS
    ▼
Astro API routes (/api/ppe, /api/detect)
    ├── RL_PPE / RL_DETECT   IP + signed-session rate limits
    ├── BUDGET (Durable Object)  global daily cap
    ├── env.AI.run(...)      bounded DETR / PPE model
    └── ANALYTICS.writeDataPoint(...)
                                    │
            cron (scheduled handler)│  monthly + daily
                                    ▼
            Analytics Engine SQL API ──► EMAIL.send(report)
```

## Usage analytics & email reports

Every inference writes one Analytics Engine data point, so you can see **where** traffic comes from (country / colo / city) and **how much** there is (per endpoint, per day), including how often requests were rate-limited or hit the daily cap.

The Worker's `scheduled()` handler emails reports (configurable in `wrangler.jsonc` `vars`):

- **Monthly summary** (`0 14 1 * *`): always sent; subject escalates to `[ALERT]` when monthly inferences exceed `USAGE_ALERT_THRESHOLD`.
- **Daily spike alert** (`0 14 * * *`): sent only when the prior day's inferences exceed `DAILY_SPIKE_THRESHOLD`.

Reports are optional and best-effort; the demo runs without them. Reports are sent from `REPORT_EMAIL_FROM` to `REPORT_EMAIL_TO` when configured. Three prerequisites for sending:

1. Onboard the send-from domain once: `npx wrangler email sending enable <yourdomain>`
2. Set `CF_ACCOUNT_ID` in `wrangler.jsonc` `vars` to the account that owns the Analytics Engine dataset.
3. Create an API token with **Account Analytics: Read** and store it as a secret so `scheduled()` can query the SQL API:
   ```sh
   npx wrangler secret put AE_SQL_API_TOKEN
   ```

## Self-hosting / production

This repo is meant to be cloned and deployed. For a private or production deployment:

1. Provision a fresh `DEMO_SESSION_SECRET` of at least 32 random characters out of band: `openssl rand -hex 32 | npx wrangler secret put DEMO_SESSION_SECRET`. For local development, copy `.dev.vars.example` to `.dev.vars` and set the same variable.
2. Keep `PUBLIC_DEMO_MODE="true"` for bounded public detection and visual evaluation. An explicit `"false"` opts out of inference quotas, uses a 3s continuous cadence, and permits up to 12 person crops per frame. Required admission bindings fail closed if missing; only reporting is optional.
3. **Optional access control:** put the Worker behind [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/) (e.g. restrict to your email domain) in the Zero Trust dashboard. Access is configured at the platform level, not in this repo.

## Development

Workers AI bindings are remote, so Wrangler needs to know which Cloudflare account to use when more than one account is logged in.

```sh
CLOUDFLARE_ACCOUNT_ID=<account_id> npm run dev
```

Then open `http://localhost:4321` and start the camera. (Demo guardrails are generous enough that local development never hits them; reporting bindings are inert locally.)

To exercise the cron reports locally:

```sh
npx wrangler dev --test-scheduled
# then trigger a schedule:
curl "http://localhost:8787/cdn-cgi/handler/scheduled?cron=0+14+1+*+*"
```

## Build

```sh
CLOUDFLARE_ACCOUNT_ID=<account_id> npm run build
```

The build regenerates `worker-configuration.d.ts` before running Astro.

## Deploy

```sh
CLOUDFLARE_ACCOUNT_ID=<account_id> npm run deploy
```

The hosted demo is served at both `video-detection.cloudflare.app` and the account's `workers.dev` subdomain.

## Llama Vision license

`@cf/meta/llama-3.2-11b-vision-instruct` requires a one-time license agreement per Cloudflare account. The PPE endpoint lazily sends `{ prompt: "agree" }` and retries if Workers AI returns a license-agreement error on the first Llama request.
