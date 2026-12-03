# Telnyx Technical Growth Engine

Give it a model ID. It benchmarks that model on Telnyx and two competing providers, turns the results into a
landing page with a working playground, drafts an X campaign with tracking links, and reports conversions per post.
Run it again with a different model ID and nothing in the code changes.

```bash
node src/cli.js run --model <model-id>          # or: POST /api/runs
```

> **Status of this document.** Everything here describes what the code does and what was actually run. Items marked
> **** are the author's own figures (hours, spend). See [Verification status](#9-verification-status) for exactly
> what has and has not been exercised against real providers.

## Submission summary

- **Live deployment:** https://growth-engine-98959e8c-f.telnyxcompute.com (Telnyx Edge Compute, function `growth-engine`).
- **Two models benchmarked, no code change between them:** `meta-llama/Llama-3.3-70B-Instruct` and `google/gemma-4-26B-A4B-it`,
  each on **Telnyx vs Cloudflare Workers AI** (20 prompts x 3 iterations x 2 providers = 120 requests per model; 60/60 successful per provider in both runs).
  Pages per model: `/models/<slug>` (landing + playground), `/raw/<slug>` (every request), `/campaigns/<slug>`, `/reports/<slug>`.
- **Only one competitor.** The engine supports up to three providers (a second one is optional config: `COMP2_*`), but a second
  competitor was not available without paying out of pocket, so both runs compare two providers. Providers must expose an OpenAI-compatible chat API.
- **Measured from a single local machine over one network connection.** No other vantage point was used; see [Limitations](#10-limitations).
- **The numbers are not all flattering, and the pages say so.** Where a competitor is faster or cheaper, the page and the generated copy say that too
  (for example, on Gemma 4 26B Cloudflare has the lower median TTFT and the lower price, while Telnyx has the much better p95 TTFT; both had 60/60 successful requests).
- **Nothing is published to X.** Posts and replies are drafts; "Approve" is an internal status only.
- **Review controls are open to everyone in this demo** (`PUBLIC_CONTROLS=1`) so the deployment can be tried without credentials.
  Starting a benchmark run (`/api/runs`, which spends provider credits) is admin-only. Separating admins from read-only viewers
  (per-user roles) is not built and would need coordination with Telnyx on who gets which permission.

---

## 1. Setup

Requirements: **Node.js 20+** (developed on 22). No build step.

```bash
npm install
cp .env.example .env                 # add keys; .env is git-ignored
```

### Try it without any keys (mock mode)

```bash
node src/cli.js run --model meta-llama/Llama-3.3-70B-Instruct --mock --simulate-failure
node src/cli.js run --model meta-llama/Llama-3.3-70B-Instruct --mock --retry-failed
node src/cli.js serve                # http://localhost:3000
```

Mock mode uses deterministic synthetic timings. Every mock run, page, chart and graphic is labelled **MOCK DATA**, and
mock items cannot be approved for posting. Mock data is stored with `source = 'mock'` and is never mixed with live data.

### Run it for real

1. Put the Telnyx key and both competitors' base URLs, keys and model IDs in `.env`.
2. Fill in per-1M-token prices **with a source URL for each** (cost is reported as `unknown` until you do; nothing is guessed).
3. Smoke test first, then the full run:

```bash
node src/cli.js run --model <telnyx-model-id> --comp1 <model-id-at-competitor-A> --comp2 <model-id-at-competitor-B> --limit 2 --iterations 1
node src/cli.js run --model <telnyx-model-id> --comp1 <...> --comp2 <...>
```

### CLI

| Command | What it does |
|---|---|
| `run --model <id> [--comp1 <id>] [--comp2 <id>]` | Benchmark, then generate the campaign |
| `--mock` | Synthetic providers, no keys needed |
| `--simulate-failure` | Inject transient and permanent errors on one provider |
| `--retry-failed` | Re-attempt only requests that ended in error |
| `--interrupt-after N` | Stop after N requests (simulated crash); re-running resumes |
| `--limit N` / `--iterations N` | Smaller runs for smoke tests |
| `--llm` | Write campaign copy with Telnyx Inference (numbers still come from code) |
| `--no-campaign` / `--base-url <url>` | Skip campaign generation / set the public URL used in tracking links |
| `campaign <slug>` | Regenerate the campaign from the latest benchmark |
| `serve [--port]` | Start the web app |
| `list` / `report <slug>` | Inspect runs / print a summary |

### HTTP API

`POST /api/runs` with `{"model": "...", "comp1": "...", "comp2": "...", "mock": false}` returns `202` and a job ID;
poll `GET /api/runs/:id`. Same engine as the CLI. Other options: `simulateFailure`, `retryFailed`, `fresh`, `noCampaign`, `llm`.

---

## 2. Architecture

```
                 CLI / POST /api/runs
                          |
                          v
   prompts.js ---> benchmark.js ---------> clients.js ---> Telnyx / Competitor A / Competitor B
   providers.js     retry, resume,          (live SSE or deterministic mock)
                    p50/p95, cost
                          |
                          v
        SQLite (runs, results, campaigns, items, events)  +  data/raw/<slug>-<ts>.json
                          |
          +---------------+-----------------+
          v                                 v
   campaign.js + chartGenerator.js     app.js + views.js  (Express, server-rendered HTML)
   facts -> posts, replies, PNG        /models/:slug   landing page + playground
   claim guard on every number         /campaigns/:slug review UI (nothing auto-posts)
                                       /t/:code        click tracking -> cookie -> redirect
                                       /reports/:slug  funnel per post and reply
```

| File | Responsibility |
|---|---|
| `src/cli.js` | Command line entry point, `.env` loader |
| `src/config/prompts.js` | 20 fixed, versioned prompts (5 coding, 5 reasoning, 5 JSON extraction, 5 summarization) |
| `src/config/providers.js` | Providers, benchmark constants, pricing resolution |
| `src/config/paths.js` | All writable paths, under `DATA_DIR` |
| `src/core/benchmark.js` | Run loop, retries, resume, statistics, raw export, methodology text |
| `src/core/clients.js` | Streaming clients: live OpenAI-compatible SSE and the mock |
| `src/core/campaign.js` | Facts, posts, landing copy, conversation discovery and ranking, tracking codes |
| `src/core/chartGenerator.js` | Benchmark graphic: SVG rendered to PNG with `@resvg/resvg-js` (no native toolchain) |
| `src/core/db.js` | SQLite schema and queries |
| `src/server/app.js`, `views.js` | Routes, rate limiting, attribution, HTML |

Design choices worth knowing:

- **The page is generated from results.** The landing page reads only SQLite. A second model produces a second page with no code change.
- **SQLite is the source of truth.** Runs resume from it, and a unique key `(run, provider, prompt, iteration)` makes writes idempotent.
- **No front-end build.** Tailwind and Chart.js come from CDNs; scripts are plain strings.

---

## 3. Methodology

**Design.** 20 prompts x 3 iterations x N providers (N = 2 in this submission; up to 3 supported), streamed chat completions.

**Fairness.**
- Identical prompt text, `temperature = 0`, `max_tokens = 512` for every provider.
- Providers run **in parallel** (same network conditions at the same time); requests within one provider run **sequentially**, so latency is not inflated by self-inflicted queueing.
- Iteration-major order, so an interrupted run still has balanced coverage.
- One unmeasured warm-up request per live provider (DNS, TLS, connection setup).
- Each provider is called with its own model ID. Finding comparable versions is a manual step. Used here:
  - Llama 3.3 70B: Telnyx `meta-llama/Llama-3.3-70B-Instruct` vs Cloudflare `@cf/meta/llama-3.3-70b-instruct-fp8-fast`. Cloudflare serves an **fp8** build; Telnyx does not declare its precision, so the weights are the same model but the serving precision may differ.
  - Gemma 4 26B A4B: Telnyx `google/gemma-4-26B-A4B-it` vs Cloudflare `@cf/google/gemma-4-26b-a4b-it`. Cloudflare's Gemma thinks by default and Telnyx's does not, so both are run **non-thinking**: the Cloudflare run sends `chat_template_kwargs.enable_thinking=false` through `COMP1_EXTRA_BODY`, which is recorded as `extra_body` next to the numbers in the raw file.

**Metrics** (all from `performance.now()`):
- **TTFT**: request start to first streamed content token.
- **End-to-end latency**: request start to end of stream.
- **Output tokens per second**: `(output_tokens - 1) / (e2e - ttft)`, i.e. decode speed excluding TTFT.
- **p50 / p95**: nearest-rank over successful requests (every reported value is a real observation). **Error rate** is over all requests.
- **Cost**: `input_tokens x price_in + output_tokens x price_out`, using provider-reported usage when available, otherwise an estimate of about 4 characters per token, flagged `estimated` per request. Prices come from `.env` (or `PRICING` in `providers.js`) with a source URL, shown on the landing page. **Unknown price means unknown cost.**

**Reliability.** HTTP 429, 502, 503, 504 and network errors retry up to 4 attempts with exponential backoff plus jitter, honoring `Retry-After`. Each attempt is timed independently and only the final attempt is recorded; retried requests are counted in the report. Other errors are recorded as failures. If a provider rejects `stream_options.include_usage`, the client retries once without it and remembers that for the run (or set `STREAM_USAGE=0`); tokens are then estimated and flagged.

**Raw results.** Every request is written to `data/raw/<model-slug>-<timestamp>.json` together with the methodology and provider configuration (no keys), and is downloadable from the landing page at `/raw/:slug`.

**Pricing sources.** Prices are documented in `PRICING` (`src/config/providers.js`) with source and check date; `node src/cli.js reprice <slug>` recomputes cost for a finished run from stored token counts without calling any provider.

| Provider | Model | $/1M in | $/1M out | Source | Checked |
|---|---|---|---|---|---|
| Cloudflare Workers AI | Llama 3.3 70B fp8-fast | 0.293 | 2.253 | developers.cloudflare.com/workers-ai/platform/pricing | 2026-12-02 |
| Cloudflare Workers AI | Gemma 4 26B A4B | 0.10 | 0.30 | developers.cloudflare.com/workers-ai/platform/pricing | 2026-12-03 |
| Telnyx | Gemma 4 26B A4B | 0.13 | 0.40 | telnyx.com/pricing/inference-api (the page does not state the service tier of this row) | 2026-12-03 |
| Telnyx | Llama 3.3 70B | unknown | unknown | The pricing page does not list it; the model page gives only a blended $0.0006 per 1K tokens with no input/output split | 2026-12-03 |

Telnyx Llama cost is therefore reported as **unknown** (and the cost chart is hidden for that model) rather than guessed.

---

## 4. Campaign generation

- **Numbers come from code, words may come from a model.** `computeFacts()` derives every figure and which provider ranks first. With `--llm`, Telnyx Inference writes the wording; every number in the output is checked against the allowed set, and posts that invent a number, exceed 280 characters (links count as 23) or omit the link are **rejected and replaced by a deterministic template**.
- **Replies use the conversation only as context.** The model reads the tweet to match its topic; every number must come from our benchmark, so figures quoted by the tweet's author are rejected by the claim guard and the reply falls back to a template. Each reply must say it is from Telnyx and name every compared provider.
- **Honest by default.** If Telnyx is not first on a metric, the copy says so. If a price is unknown, the cost hook is replaced by a p95 latency hook rather than inventing a figure. Selecting only favourable angles is a deliberate, configurable product decision, not the default.
- **Three posts** with distinct hooks (time to first token; cost or p95; code throughput), the benchmark graphic, and **up to 10 ranked replies**.
- **Conversation discovery uses authorized access only:** X API v2 recent search (`X_BEARER_TOKEN`), a manual import (`DATA_DIR/conversations.json`), or mock fixtures. **In this submission discovery is a manual import of 11 tweets whose text was copied by hand from the tweets themselves (verbatim excerpts); the dynamic X API path exists but needs a paid X API tier and ongoing monitoring to follow new conversations.** After the relevance filter, Llama has 10 replies (one tweet has only a title and scores zero) and Gemma 8 (two more tweets are about Llama specifically), and the Gemma campaign page states that. With none configured, the campaign records the limitation instead of scraping. Relevance score = 0.45 topic + 0.30 buying intent + 0.15 engagement + 0.10 recency; the breakdown is shown in the review UI. If fewer than 10 qualify, the reason is stored and displayed.
- **Nothing is posted.** All items are drafts; replies identify the author as Telnyx. Approval is a manual step in the review UI, and mock items cannot be approved.
- **Tracking.** Every post and reply gets a unique `/t/<code>` link.

---

## 5. Measurement

`/t/<code>` records a click, sets a first-party `ref_code` cookie (7 days) and redirects to the model page. Page views, playground runs, successful inference calls and signup clicks inherit the code. Rules:

- Counts are **distinct visitor sessions** per stage, so refreshes and repeat prompts do not inflate them.
- **Last touch wins.** A code for a different model is never credited. No cookie means "Direct".
- No IP addresses or personal data are stored; the session ID is a random cookie.
- **Test traffic is separate.** "Simulate Test Traffic" writes synthetic sessions with `is_test = 1` into a separately labelled table; real and test numbers are never added together. "Clear test traffic" removes them.
- A *signup click* is a click on the CTA, not a completed signup. Completed signups would need Telnyx-side attribution (see Scaling).

---

## 6. Security and protections

- **Credentials** live only in environment variables or `.env` (git-ignored); they are never stored in the database or raw files.
- **Playground:** 5 requests per minute per IP, a daily cap (default 300) that protects credits across many IPs, prompts limited to 1000 characters, `max_tokens = 300`.
- **Admin token.** `/api/runs` always requires `ADMIN_TOKEN` (header, or `?token=` once, which sets an HttpOnly cookie); in production with no token set it returns 503 rather than staying open.
- **Review pages are readable by anyone.** The controls (approve, simulate, clear test traffic) are hidden and their endpoints rejected unless the visitor has the token, **except** when `PUBLIC_CONTROLS=1`, which opens exactly those three controls to everyone (demo mode, shown in a banner on the pages). There are no per-user accounts or roles; that needs a decision with Telnyx on who may control what.
- Output is HTML-escaped; JSON embedded in pages is escaped against `</script>` injection.

---

## 7. Deployment

```bash
docker build -t growth-engine .
docker run -p 8080:8080 -v ge-data:/data \
  -e ADMIN_TOKEN=<long random> -e BASE_URL=https://<public-host> -e TRUST_PROXY=1 \
  -e TELNYX_API_KEY=<key> growth-engine
```

| Variable | Purpose |
|---|---|
| `TELNYX_API_KEY`, `TELNYX_BASE_URL` | Telnyx Inference (default base `https://api.telnyx.com/v2/ai/openai`) |
| `COMPn_NAME/BASE_URL/API_KEY/MODEL`, `*_PRICE_IN/OUT/SOURCE` | Competitors and pricing |
| `ADMIN_TOKEN` | Protects admin routes (required in production) |
| `BASE_URL` | Public URL written into tracking links **at generation time**; set it before generating campaigns |
| `TRUST_PROXY` | Set to `1` behind a proxy so rate limiting sees real client IPs |
| `DATA_DIR` | Location of SQLite and raw files; **mount a persistent volume** (`/data` in the image) |
| `X_BEARER_TOKEN` | Optional: X API recent search |
| `SIGNUP_URL` | CTA destination (default `https://telnyx.com/sign-up`) |
| `STREAM_USAGE=0` | Do not request token usage in streams |
| `PLAYGROUND_LIVE=1` | Let the playground call Telnyx for models whose benchmark was mock (default: mock stream) |

**Telnyx Edge Compute.** Deployed as function `growth-engine` at https://growth-engine-98959e8c-f.telnyxcompute.com.
- **Deploy path.** A GitHub Actions workflow (`.github/workflows/deploy-edge.yml`, manual `workflow_dispatch`) installs the `telnyx-edge` CLI, authenticates with the repo secret `TELNYX_API_KEY`, copies only the files needed (`index.js`, `package.json`, lockfile, `func.toml`, `src`, `assets`, `seed`) into a clean directory and ships it. Dependencies (including the native `better-sqlite3` module) are built by Edge in a Linux container, which is why the SQLite driver version is pinned to one with a Node 24 prebuild. Secrets (API keys, `ADMIN_TOKEN`, `PUBLIC_CONTROLS`) are stored on Edge, not in the repo.
- **Persistence.** Each deploy starts a fresh container with an empty `DATA_DIR`. Official benchmark data is therefore **baked in as a seed**: run locally with `DATA_DIR=../official-data`, then `node src/cli.js snapshot` writes `./seed` (database, raw JSON, graphics), which is committed and restored automatically when the database is missing. Data created on the running deployment (clicks, approvals, small runs started with `POST /api/runs`) lives in `/tmp` and is lost on the next deploy.

---

## 8. Repeat, failure handling and retry

- **Second model:** run the same command with another `--model`, or the same `POST /api/runs`. No code changes: pages, charts, campaign and report are all generated from the stored results.
- **A failed request:** `--simulate-failure` makes one provider return transient 429/503 errors (absorbed by backoff and counted as retried) and two permanent errors (recorded as failures, counted in the error rate). The run finishes as `completed_with_errors`.
- **Retry:** `--retry-failed` re-attempts only the failed requests and the run becomes `completed`. The CLI regenerates the campaign automatically once a run completes, so posts reflect the corrected numbers (via the API, leave out `noCampaign`, or call `campaign <slug>`). Tracking links from the earlier campaign stop being the latest; do not publish posts before the run has settled.
- **Crash recovery:** `--interrupt-after N` simulates a crash; re-running resumes without repeating completed requests.

---

## 9. Verification status

| Area | How it was verified |
|---|---|
| Benchmark engine, retries, resume, statistics | Mock mode, including injected failures, interruption and resume |
| Live streaming client (SSE parsing, TTFT, usage, 429 with `Retry-After`) | Against a local OpenAI-style test server (`test/fake-server.js`), **not against real providers** |
| `stream_options` rejection fallback | Against a local strict server |
| Campaign copy and claim guard | Mock data; LLM path against a test server that returns invented numbers, which were rejected |
| Web app, attribution, rate limiting, admin protection, simulation, run API | HTTP tests against a locally running server |
| Container behaviour | Install and run steps replicated in a clean directory; the Docker image itself was **not built** in the authoring environment |
| Real provider runs | Two live runs (Llama 3.3 70B and Gemma 4 26B A4B), Telnyx vs Cloudflare Workers AI, 60/60 successful requests per provider |
| Playground against live Telnyx | Verified on the deployment (response labelled "Live Telnyx Inference response"); it falls back to a labelled mock stream when no key or no live run is present |
| X API discovery | **Not exercised**: no X API access was available. Discovery in the submission is a manual import of hand-verified tweets |
| Edge Compute deployment | Deployed through GitHub Actions; health, landing pages, playground, tracking links, reports and the run API checked on the public URL |

---

## 10. Limitations

- **One client location and time window.** Results vary by region, time of day and provider load. Any provider incident during the run affects the numbers; provider status pages were not monitored during the runs.
- **Single machine, single network connection.** Timings include the author's local path to each provider, so they say nothing about other locations; a server nearer to one provider's edge would change TTFT.
- **Speed only, not quality.** Nothing here measures answer quality, tool calling or reasoning; the Gemma runs are non-thinking for both providers.
- **Prices:** Telnyx Llama 3.3 70B has no documented input/output split and is unpriced; the Telnyx Gemma price row does not state its service tier.
- **Review controls are open in the demo** (`PUBLIC_CONTROLS=1`) and there are no per-user roles.
- **60 successful samples per provider** give wide p95 intervals. Treat p95 differences between close providers as inconclusive.
- **"Same model" is approximate.** Providers may use different quantization, serving stacks or tokenizers; usage counts can differ slightly.
- **Cost depends on documented prices** and the usage numbers reported or estimated; it excludes free tiers, discounts, rate-limit effects and failed-request charges.
- **Max tokens is capped at 512**, so very long generations are not measured.
- **Non-streaming and concurrent-load behaviour are not measured**; this is a single-user latency benchmark.
- **Discovery needs authorized access.** Without a paid X API tier or a manual export, fewer or zero conversations are drafted, and the limitation is shown in the UI.
- **Attribution is cookie-based, last-touch, and counts signup clicks, not completed signups.** Bots are not filtered. Cross-device journeys are not linked.
- **Operational:** the playground rate limiter and run-job registry are in memory (reset on restart, not shared across instances). SQLite assumes one instance and a persistent disk.
- Mock timing is synthetic and, on some operating systems, distorted by timer resolution. It exists to test the pipeline, never to make claims.

---

## 11. Scaling to 100 campaigns per month

That is roughly three runs a day, which this design handles without architectural change; the work is in making it unattended and safe.

**Cost and time per run.** Upper bound: 60 requests x 3 providers x 512 output tokens = 92,160 output tokens, plus roughly 20,000 input tokens (exact token counts per run are in the raw files). At 100 runs per month that is under 10M output tokens in total; multiply by the documented prices. Wall-clock time per run is dominated by sequential requests within each provider: about 7 to 8 minutes for a 120-request, two-provider run (Llama 7 min, Gemma 8 min).

**What breaks first, and the fix**
1. **Run orchestration.** Jobs are in-memory and the web process runs them. Move to a durable job table with a separate worker process, per-provider concurrency limits and queueing, so a deploy never kills a run (runs already resume from SQLite).
2. **SQLite.** Fine for one writer. Move to Postgres once the web app and workers are separate processes or instances; the schema and queries are small and portable.
3. **Rate limiting and state.** Replace the in-memory limiter with a shared store (Edge KV or Redis) so limits hold across instances.
4. **Artifacts.** Move raw JSON and graphics to object storage, referenced by URL.

**What this submission does not yet do at that scale (honest gaps)**
1. **Discovery is the first bottleneck.** Here the conversations are a hand-verified manual import (11 tweets). That does not survive 100 campaigns. The fix is the X API path that already exists (`X_BEARER_TOKEN`, needs a paid tier) with per-model queries, a store of already-handled conversation IDs to avoid duplicates, and a monitor for query quality, because discovery needs ongoing watching rather than a one-off run.
2. **Providers.** The engine supports at most three providers and only OpenAI-compatible streaming chat APIs. Scaling needs adapters for other API shapes and a reviewed competitor list per model family (which pairs are comparable, and at what precision).
3. **Roles.** Review controls are open in the demo and protected by one shared admin token otherwise. At 100 campaigns per month this needs real roles (admin who approves, read-only viewers) and an audit log of who approved what; the demo deliberately leaves that for coordination with Telnyx.
4. **Pricing is semi-manual.** Prices are entered with a source and date; some are not published in a usable form (for example Telnyx Llama 3.3 70B has no input/output split). A price table with an age check, and a "cost unknown" state like the one used here, are the safe default.

**Automation**
- **Model release detection:** poll the provider's model list (or a release feed) and enqueue a run for each new model ID, with a human approval gate before any campaign is published.
- **Comparable-model mapping:** keep a table of model family to competitor model IDs, reviewed once, so a launch needs no manual lookup.
- **Pricing:** store prices with source URL and check date in a table, and fail a run (or flag it) when a price is older than a set age.
- **Benchmark freshness and drift:** re-run on a schedule, compare to the last run, and flag large changes before they appear on a public page.

**Measurement and learning**
- Replace "signup click" with real attribution by passing the tracking code through the signup flow (UTM or a signup parameter) and reading conversions on the Telnyx side.
- Add bot filtering, and compare hooks across campaigns to feed the next round of copy (an automated feedback loop).

**Governance**
- Keep human approval for every post and reply; add an audit log of who approved what.
- Budget caps per run and per month on benchmark and playground spend, with alerts.
- Publish through the official X API only after approval; keep the reply disclosure ("we're Telnyx").

---

## 12. Time and cost **[EDIT hours and spend]**

**Total time: about 20 hours**.
Rough shape: the first phase (research, engine, campaign generator and web app) was built against mock providers while account setup and credentials were pending;
the last days went on Edge Compute deployment, the two live benchmark runs, fixes found while verifying them, the README and the demo video.

| Spend | Amount |
|---|---|
| Telnyx credits used | Under $1 (benchmark requests cost well under one cent per model at the listed prices, plus a small amount for campaign copy and playground tests) |
| Competitor credentials used | Cloudflare Workers AI account (benchmark cost under one cent per model at list price) |
| Own money | $0 |


The first phase (engine, campaign generator, server) was built against mock providers while account setup and
credentials were pending; real benchmark numbers came from the live run described above.