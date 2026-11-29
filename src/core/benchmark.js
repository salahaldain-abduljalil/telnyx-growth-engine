// Benchmark engine: N prompts x K iterations x 3 providers, streamed, timed with performance.now().
// Resumable (SQLite is the source of truth), retries 429/5xx with exponential backoff, writes raw JSON.
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { PROMPTS, PROMPTS_VERSION } from '../config/prompts.js';
import { buildProviders, publicProvider, MAX_TOKENS, TEMPERATURE, ITERATIONS, MAX_ATTEMPTS } from '../config/providers.js';
import { RAW_DIR } from '../config/paths.js';
import { stream, sleep, HttpError, isRetryable, SPEED } from './clients.js';
import * as store from './db.js';

export const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// ---------------------------------------------------------------- stats
/** Nearest-rank percentile (no interpolation: every reported value is a real observation). */
export const percentile = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil((p / 100) * s.length) - 1)];
};
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const round = (n, d = 1) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);

export function summarize(results, providers) {
  return Object.fromEntries(providers.map((p) => {
    const rows = results.filter((r) => r.provider === p.key);
    const ok = rows.filter((r) => r.status === 'ok');
    const inTok = ok.reduce((s, r) => s + (r.input_tokens || 0), 0);
    const outTok = ok.reduce((s, r) => s + (r.output_tokens || 0), 0);
    const costKnown = p.price && ok.length > 0;
    const totalCost = costKnown ? ok.reduce((s, r) => s + (r.cost_usd || 0), 0) : null;
    return [p.key, {
      label: p.label, model: p.model,
      requests: rows.length, ok: ok.length, errors: rows.length - ok.length,
      error_rate_pct: round(rows.length ? ((rows.length - ok.length) / rows.length) * 100 : 0, 2),
      retried_requests: rows.filter((r) => r.attempts > 1).length,   // succeeded or failed after >1 attempt
      ttft_p50_ms: round(percentile(ok.map((r) => r.ttft_ms), 50)),
      ttft_p95_ms: round(percentile(ok.map((r) => r.ttft_ms), 95)),
      e2e_p50_ms: round(percentile(ok.map((r) => r.e2e_ms), 50)),
      e2e_p95_ms: round(percentile(ok.map((r) => r.e2e_ms), 95)),
      tokens_per_sec_mean: round(mean(ok.map((r) => r.tokens_per_sec).filter((x) => x != null))),
      input_tokens: inTok, output_tokens: outTok,
      cost_total_usd: round(totalCost, 6),                                         // null = pricing unknown
      cost_per_1m_tokens_blended_usd: costKnown && inTok + outTok ? round((totalCost / (inTok + outTok)) * 1e6, 4) : null,
      price_per_1m: p.price ? { input: p.price.in, output: p.price.out, source: p.price.source } : null,
      usage_estimated_requests: ok.filter((r) => r.usage_source === 'estimated').length,
    }];
  }));
}

// ---------------------------------------------------------------- one request (with retries)
function backoffMs(attempt, err, isMock) {
  const base = Number(process.env.BACKOFF_BASE_MS || (isMock ? 40 : 500));
  const wait = err.retryAfterMs ?? base * 2 ** attempt;                    // honor Retry-After when sent
  return Math.min(15_000, wait * (1 + Math.random() * 0.25));              // + up to 25% jitter
}

async function runOne(p, prompt, iteration, ctx) {
  for (let attempt = 0; ; attempt++) {
    const t0 = performance.now();
    let ttft = null, text = '', usage = null;
    try {
      for await (const ev of stream(p, prompt, { ...ctx, iteration, attempt })) {
        if (ev.type === 'content') { if (ttft === null) ttft = performance.now() - t0; text += ev.text; }
        else usage = ev;
      }
      const k = p.mock ? SPEED : 1;                                         // mock runs faster than real time; rescale to a virtual clock
      const e2e = (performance.now() - t0) * k;
      if (ttft !== null) ttft *= k;
      if (ttft === null) throw new HttpError(502, 'empty response (no content tokens)');

      // Prefer provider-reported usage; otherwise estimate (~4 chars/token) and flag it.
      const reported = usage?.output != null;
      const outTok = reported ? usage.output : Math.max(1, Math.round(text.length / 4));
      const inTok = usage?.input ?? Math.round(prompt.text.length / 4);
      const decodeSec = (e2e - ttft) / 1000;
      return {
        provider: p.key, prompt_id: prompt.id, iteration, status: 'ok', attempts: attempt + 1,
        ttft_ms: ttft, e2e_ms: e2e, input_tokens: inTok, output_tokens: outTok,
        usage_source: reported ? 'reported' : 'estimated',
        tokens_per_sec: outTok > 1 && decodeSec > 0 ? (outTok - 1) / decodeSec : null, // decode speed: excludes TTFT
        cost_usd: p.price ? (inTok * p.price.in + outTok * p.price.out) / 1e6 : null,
        output_text: text,
      };
    } catch (err) {
      if (!isRetryable(err) || attempt + 1 >= MAX_ATTEMPTS) {
        return { provider: p.key, prompt_id: prompt.id, iteration, status: 'error', attempts: attempt + 1,
          http_status: err.status ?? null, error: `${err.name}: ${err.message}`.slice(0, 300) };
      }
      await sleep(backoffMs(attempt, err, !!p.mock));
    }
  }
}

// ---------------------------------------------------------------- the run
/**
 * opts: { model, comp1, comp2, mock, simulateFailure, fresh, retryFailed, interruptAfter, iterations, limit, log }
 * Resume is automatic: an unfinished run for the same model+source continues where it stopped.
 * --retry-failed additionally re-attempts requests that previously ended in error.
 */
export async function runBenchmark(opts) {
  const { model, mock = false, simulateFailure = false, fresh = false, retryFailed = false, interruptAfter = null, log = console.log } = opts;
  const providers = buildProviders(opts);
  const slug = slugify(model);
  const source = mock ? 'mock' : 'live';

  let run = fresh ? null : store.findResumableRun(slug, source, retryFailed);
  let cfg;
  if (run) {
    cfg = JSON.parse(run.config);                                           // resume with the ORIGINAL config
    store.bumpResumes(run.id);
    if (retryFailed) store.deleteErrorRows(run.id);
    run = store.getRun(run.id);
    log(`Resuming run #${run.id} (${slug}, ${source}); skipping completed requests.`);
  } else {
    cfg = {
      iterations: opts.iterations ?? ITERATIONS, prompts: Math.min(opts.limit ?? PROMPTS.length, PROMPTS.length),
      prompts_version: PROMPTS_VERSION, max_tokens: MAX_TOKENS, temperature: TEMPERATURE, max_attempts: MAX_ATTEMPTS,
      simulate_failure: simulateFailure, providers: providers.map(publicProvider),
    };
    const id = store.createRun({ slug, model, source, config: cfg });
    run = store.getRun(id);
    log(`Started run #${id} (${slug}, ${source}).`);
  }
  store.setRunStatus(run.id, 'running');

  const prompts = PROMPTS.slice(0, cfg.prompts);
  const done = store.doneKeys(run.id);
  // Iteration-major order: an interrupted run still has balanced coverage across prompts.
  const tasks = [];
  for (let it = 1; it <= cfg.iterations; it++)
    for (const pr of prompts) tasks.push({ pr, it });

  const ctx = { simulateFailure, resumes: run.resumes };
  const total = providers.length * tasks.length;
  let newlyDone = 0, stop = false;

  // Providers run concurrently (same network conditions at the same time); requests within a provider are sequential
  // so we measure latency of one request at a time, not self-inflicted queueing.
  await Promise.all(providers.map(async (p) => {
    if (!p.mock) {                                                          // unmeasured warm-up: DNS/TLS/connection setup
      try { for await (const _ of stream(p, { id: 'warmup', category: 'json', text: 'Reply with the single word: ok' }, { ...ctx, iteration: 0, attempt: 0 })); } catch { /* ignore */ }
    }
    for (const { pr, it } of tasks) {
      if (stop) return;
      if (done.has(`${p.key}|${pr.id}|${it}`)) continue;
      const row = await runOne(p, pr, it, ctx);
      store.saveResult(run.id, row);
      newlyDone++;
      const doneNow = store.getResults(run.id).length;
      log(`  [${p.key.padEnd(6)}] ${pr.id} #${it} ${row.status === 'ok'
        ? `ok  ttft ${row.ttft_ms.toFixed(0)}ms  e2e ${row.e2e_ms.toFixed(0)}ms${row.attempts > 1 ? `  (after ${row.attempts} attempts)` : ''}`
        : `ERR ${row.error}  (${row.attempts} attempts)`}   ${doneNow}/${total}`);
      if (interruptAfter && newlyDone >= interruptAfter) stop = true;       // simulated crash for the resume demo
    }
  }));

  const results = store.getResults(run.id);
  const summary = summarize(results, providers);
  const failed = results.filter((r) => r.status === 'error').length;
  const complete = results.length >= total;
  const status = !complete || stop ? 'interrupted' : failed ? 'completed_with_errors' : 'completed';

  // Raw, auditable dump: every request + the exact method used.
  fs.mkdirSync(RAW_DIR, { recursive: true });
  const rawPath = path.join(RAW_DIR, `${slug}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(rawPath, JSON.stringify({
    run: { id: run.id, slug, model, source, status, resumes: run.resumes, created_at: run.created_at },
    methodology: methodology(cfg),
    providers: cfg.providers,
    prompts,
    summary,
    results,
  }, null, 2));

  store.finishRun(run.id, status, rawPath, summary);
  return { runId: run.id, slug, source, status, summary, rawPath, total, completed: results.length, failed };
}

/** Human-readable method statement, embedded in raw output and reused by the landing page. */
export const methodology = (cfg) => ({
  design: `${cfg.prompts} fixed prompts (v${cfg.prompts_version}) x ${cfg.iterations} iterations x ${cfg.providers.length} providers, streamed chat completions.`,
  identical_inputs: `Same prompt text, temperature=${cfg.temperature}, max_tokens=${cfg.max_tokens} for every provider.`,
  ttft: 'Time from request start to first streamed content token, via performance.now().',
  e2e: 'Time from request start to end of stream.',
  tokens_per_sec: '(output_tokens - 1) / (e2e - ttft): decode throughput, excludes TTFT.',
  percentiles: 'Nearest-rank p50/p95 over successful requests. Error rate is over all requests.',
  retries: `429/502/503/504 and network errors retried up to ${cfg.max_attempts} attempts with exponential backoff + jitter; each attempt is timed independently, only the final attempt is recorded, and retries are counted in retried_requests.`,
  cost: 'input/output tokens (provider-reported usage when available, else ~4 chars/token estimate, flagged) x public per-1M-token prices; unknown prices yield unknown cost.',
  concurrency: 'Providers run in parallel; requests within a provider run sequentially. Unmeasured warm-up request per live provider.',
  limitations: [
    'One client location; results vary by region, time of day and provider load.',
    '60 samples per provider gives wide p95 confidence intervals.',
    'Providers may use different serving stacks/quantization for nominally the same model.',
    'Tokenizer-reported usage can differ slightly between providers.',
  ],
});
