# Cloudflare Video Detection Demo

Astro + Cloudflare Workers demo for bounded live object detection, zone monitoring, per-person **Workers AI visual evaluation**, and structured decisions and extraction with **Clef Flash** and **Clairic**. The browser samples device-camera frames, Workers AI finds people and objects, and structured vision models answer typed questions or read typed values from each frame.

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
| `/decide` | Typed `noul` / `choice` / `score` questions in one forward pass, with presets for face emoji, hand signs, safety and sorting, plain-text categories, and a live JSON editor | `@cf/cloudflare/clef-flash` |
| `/extract` | Typed field extraction with a confidence or p10–p90 interval per value, with presets and a live Field Schema editor | `@cf/cloudflare/clairic` (preview) |
| `/extract-decide` | Recipes that gate and route with Clef Flash, measure with Clairic, and finish with deterministic Worker maths (Drink Check, Finger Math, Tech Neck, Watch Reader) | Clef Flash + Clairic |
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

## Decide, Extract, and Extract + Decide

These three views were contributed by [Brady Joslin](https://github.com/bradyjoslin) ([vision demo PR #1](https://github.com/Gryczka/cloudflare-workers-ai-vision-demo/pull/1)). In the hosted demo they sit behind the same signed-session, IP, image and daily-budget guards as the rest of the app (see below).

The `/decide` view and `POST /api/decide` endpoint evaluate live frames against typed decision schemas using `@cf/cloudflare/clef-flash`:

- **`noul`**: binary probability (`P(yes)` in `[0, 1]`) with a Yes/No verdict badge and probability meter.
- **`choice`**: multi-class distribution (2–255 options) with the winning choice, confidence, and sorted option probability bars.
- **`score`**: ordered rubric (2–10 levels) with probability-weighted expected score, active legend label, confidence, and per-level probability bars.
- **Safety & Field** (`?preset=safety`): a site safety check against a stated rule ("hardhat and hi-vis vest required"). Clef Flash answers person in view, headwear, hi-vis vest, visible hazard, and a safety level whose options name what you can see: 🟢 All clear · 🟡 Check (can't tell) · 🟠 Violation (missing a hardhat or vest) · 🔴 Stop work (missing both, or near a hazard). The view shows the level large with a checklist of what it saw (⛑️ Hardhat ❌ baseball cap 82% · 🦺 Hi-vis vest ✅ 91%). At a booth everyone starts 🟠; put on a hardhat and vest to go 🟢.
- **Face Emoji** (`?preset=emoji`): Clef Flash checks a face is visible and picks the emoji that best matches it from 70 options in one call. Each option's description leads with the emoji and says what the face looks like (`src/lib/emoji-faces.ts`). The view shows the winning emoji large, with the next three and their probabilities. Expressions only: no one is identified and nothing is stored.
- **Hand Signs** (`?preset=hands`): show one hand to match a thumbs-up, thumbs-down, peace sign, OK sign, pointing finger, open palm, or fist to its emoji. The model can also report an unclear sign or no hand.
- **Custom Categories** (`?preset=categories`): type up to 16 labels, separated by commas or new lines, and choose **Apply categories**. Each label gets an independent yes/no probability in the same Clef Flash call. The list is saved in this browser.
- **Which Bin?** (`?preset=bin`): hold up something you'd throw away. One Clef Flash call, four questions: is an item shown, which of 17 common booth items it is, which bin (compost, recycling, landfill, special drop-off) its main body goes in, and which bin its lid or cap goes in, under typical US curbside rules. Other parts with an obvious bin (a cup's cardboard sleeve, a badge's paper insert) come from a fixed table in `src/lib/bins.ts`, marked "rule". The view lists the picked item's parts (coffee cup: lid → landfill, cup → landfill, sleeve → recycling) and shows only the relevant question cards. Empty frames show "Hold up something you'd throw away." About 1 s and 2,100 input tokens per frame.
- **Presets & custom JSON**: choose a built-in question preset and open the live question editor (`Edit questions (E)` or press `E`) to edit `state` and `questions` JSON directly in the browser (persisted in `localStorage`).

The `/extract` view and `POST /api/extract` endpoint read typed values from live frames against a **Field Schema** using `@cf/cloudflare/clairic` (preview):

- **Scalars** (`text`, `number`, `date`, `time`, `datetime`, `duration`): the value, or *Not found* with the model's best guess and `P(not present)`, plus a confidence bar.
- **`list`**: the extracted items as chips (`items` is `text`, `number`, or `date`).
- **`estimate`**: the median with its p10–p90 interval drawn across the field's `min`–`max` range.
- **`forecast`**: one median and interval per step (`horizon`, `interval`).
- **Presets & custom JSON**: switch between `Webcam & Objects` (`?preset=scene`) and `Site & Gauges` (`?preset=site`), or open the live field editor (`Edit fields (E)` or press `E`) to edit `state` and `fields` JSON (persisted in `localStorage`). An inline schema replaces the preset; it is never merged.
- **One validator**: the Field Schema rules live in `src/lib/field-schema.ts`. The API route and the bundled browser editor both import it, so the editor rejects exactly what the API would.

The `/extract-decide` view and `POST /api/extract-decide` endpoint run **recipes** that combine both models (`src/lib/extract-decide.ts`):

- **Gate → measure**: Clef Flash answers the recipe's questions first. If there is nothing to measure, Clairic is never called; otherwise the answers pick the Field Schema. *Drink Check* routes by drink type to hydration (% of a daily goal), caffeine (weighted by Clef Flash's drink-type probabilities), or alcohol (ABV from the label when readable, else a typical range → standard drinks).
- **[Finger Math](https://video-detection.cloudflare.app/extract-decide?recipe=fingers#demo)**: Clef Flash checks two hands are raised; Clairic counts the fingers on the right and left hands (plain integer counts, tuned live) and gives its own product; the Worker multiplies and shows "Clairic said X" if Clairic's product disagrees.
- **Tech Neck**: Clef Flash checks a person is in view and classifies posture; Clairic estimates forward head tilt (0–60°); the Worker converts tilt to approximate neck load from published modelling (Hansraj, 2014). Just for fun, not medical advice.
- **Watch Reader**: analog watches (the challenge) or phone lock screens. Clef Flash classifies analog vs digital, spots a seconds hand (the thinnest of three, kept out of the reading), finds the crown (so a rotated watch still works: 12 is a quarter-turn counter-clockwise from the crown), and gives each hand's rough image position. Clairic reads the time directly and measures both hands' angles. The Worker rotates everything onto the dial (`src/lib/clock.ts`), takes **minutes** from whichever Clairic reading agrees best with Clef Flash's minute-hand position, and the **hour** from Clef Flash's hour-hand position plus those minutes (so a hand nearest 4 at :50 reads 3, the classic "3:50 trap"). The browser compares the reading with its own clock, which never goes into the models' input: "4 min fast", "still on home time? (+3 h)", or "stopped, or never set?". A dial diagram shows the final hands over Clairic's measured ranges. Captured at 1280×720.
- **Settings**: only Drink Check shows one, the daily water goal (2.0–3.7 L) behind its hydration %. Standard drinks use the US definition (14 g of alcohol), are informational only, and nothing estimates impairment.

## Open public demo & rate limits

The public configuration bounds provider work with signed, expiring sessions, IP and session rate limits, image validation and persistent daily attempt caps. A cutoff is a demo guardrail rather than a product limit. A cheap disabled fallback remains available if serving is later disproven.

| Guardrail | Demo default | Enforced by |
| --- | --- | --- |
| Object detection, per session | 90/minute + IP gate | `RL_DETECT` |
| Object detection, global | 50,000 attempts/day, no retries | `BudgetCounter` |
| Visual evaluation requests, per session | 6 / minute | Workers Rate Limiting binding (`RL_PPE`) |
| Visual evaluation provider attempts, global | 2,000 / UTC day, one per crop plus retries/license calls | `BudgetCounter` Durable Object |
| Person crops per evaluation | 4 public / 12 self-hosted | API validation before provider work |
| Decide / Extract / Extract + Decide requests, per session | 30 / minute + IP gate | `RL_STRUCTURED` |
| Clef Flash + Clairic provider calls, global | 10,000 / UTC day, one per call (Extract + Decide uses up to two per frame) | `BudgetCounter` Durable Object |
| Structured schema per request | 16 KiB of questions, fields and state; state up to 2,000 characters | API validation before provider work |
| Image size | 2 MiB streamed / 2,073,600 pixels | API validation before provider work |
| Continuous cadence | PPE: 10s public / 3s self-hosted after each completed result; structured views: 3s public / 0.9–1.5s self-hosted | client scheduling + server limits |

`PUBLIC_DEMO_MODE` defaults to `"true"`. Setting it to `"false"` disables inference rate/daily quotas and raises the client cadence and person-crop cap; it does not disable signed sessions, image validation or an explicit unavailable-model fallback. Keep it true for the public garden.

## How it works

1. The browser starts `getUserMedia()` and renders the camera stream into a video element.
2. DETR returns person boxes, and the browser assigns stable IDs across frames using box overlap.
3. Analyze frame or continuous mode crops each visible person from the same captured frame and sends JSON to `/api/ppe` with the selected evaluator and edited questions.
4. The API authenticates the session, checks IP/browser rates, validates each crop and question, reserves one budget unit per crop, and evaluates crops independently.
5. The browser draws a separate label above each person's box and lists every answer in the side panel.
6. If the detector is unavailable, the full frame is evaluated as one target. Raw `image/*` requests to `/api/ppe` remain supported for the legacy aggregate API.
7. `/decide`, `/extract` and `/extract-decide` send one JPEG frame (raw `image/jpeg` for built-in presets, or JSON with a data URL and a custom schema). `src/lib/structured-guard.ts` checks the session and rate limits, validates the frame and schema size, and reserves one budget unit before each Clef Flash or Clairic call. The route handlers take an injectable AI runner, so the same code runs unguarded in offline tests.

## Architecture & bindings

![Video Detection Cloudflare architecture](docs/architecture-tile-dark.png)

A single Worker (custom entrypoint `src/worker.ts`, which wraps Astro's `handle()`):

| Binding | Type | Purpose |
| --- | --- | --- |
| `AI` | Workers AI | Guarded DETR and PPE inference |
| `SESSION` | KV | Astro session storage (provisioned on first deploy) |
| `IMAGES` | Images | Bounded image metadata inspection; no public transformation API |
| `ASSETS` | Static assets | Serves the built Astro site |
| `RL_DETECT`, `RL_PPE`, `RL_STRUCTURED` | Rate Limiting | Per-session and per-IP demo rate limits |
| `BUDGET` | Durable Object (`BudgetCounter`) | Global per-UTC-day spend cap |
| `ANALYTICS` | Analytics Engine | One data point per inference (endpoint, country, colo, city, model, outcome, latency, bytes) |
| `EMAIL` | Email Service | Monthly + daily usage reports |

```
Browser (camera + canvas overlay)
    │  on-demand JPEG over HTTPS
    ▼
Astro API routes (/api/detect, /api/ppe, /api/decide, /api/extract, /api/extract-decide)
    ├── RL_*                 IP + signed-session rate limits
    ├── BUDGET (Durable Object)  global daily cap
    ├── env.AI.run(...)      DETR / PPE evaluators / Clef Flash / Clairic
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

Workers AI has no local emulator, so `astro dev` proxies the `AI` binding to your Cloudflare account (`remoteBindings: true`); every other binding runs locally. Wrangler needs to know which account to use when more than one is logged in. Copy `.dev.vars.example` to `.dev.vars` and set `DEMO_SESSION_SECRET` first.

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

## Tests

```sh
npm test
npm run typecheck
```

The vitest suite runs offline with no Cloudflare account: admission and budget guards, image validation, the PPE evaluator contract, and the Decide / Extract / Extract + Decide request and recipe contracts.

## Build

```sh
npm run build
```

The build regenerates `worker-configuration.d.ts` and forces local bindings (`CLOUDFLARE_VITE_FORCE_LOCAL=true`), so it needs no Cloudflare credentials.

## Deploy

```sh
CLOUDFLARE_ACCOUNT_ID=<account_id> npm run deploy
```

The hosted demo is served at both `video-detection.cloudflare.app` and the account's `workers.dev` subdomain.

## Llama Vision license

`@cf/meta/llama-3.2-11b-vision-instruct` requires a one-time license agreement per Cloudflare account. The PPE endpoint lazily sends `{ prompt: "agree" }` and retries if Workers AI returns a license-agreement error on the first Llama request.

## Contributors

- [Patrick Gryczka](https://github.com/Gryczka): original demo, public-demo hardening and per-person evaluation.
- [Brady Joslin](https://github.com/bradyjoslin): Decide, Extract and Extract + Decide views, Clef Flash and Clairic integration, webcam switching, and the offline contract tests.
