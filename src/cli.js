#!/usr/bin/env node
// Usage:
//   node src/cli.js run --model <id> [--comp1 <id>] [--comp2 <id>] [--mock] [--simulate-failure]
//                       [--retry-failed] [--fresh] [--interrupt-after N] [--limit N] [--iterations N]
//                       [--no-campaign] [--llm] [--base-url <url>]
//   node src/cli.js campaign <slug> [--mock] [--llm] [--base-url <url>]
//   node src/cli.js serve [--port 3000]
//   node src/cli.js snapshot        (save DATA_DIR into ./seed, restored automatically on an empty disk)
//   node src/cli.js list
//   node src/cli.js reprice <slug>  (recompute cost of a finished run from documented prices; no provider calls)
//   node src/cli.js report <slug>
import fs from 'node:fs';
import { parseArgs } from 'node:util';

// Minimal .env loader (no dependency). Real env vars win.
if (fs.existsSync('.env')) {
  for (const l of fs.readFileSync('.env', 'utf8').split('\n')) {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2] && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const { positionals, values: v } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string' }, comp1: { type: 'string' }, comp2: { type: 'string' },
    mock: { type: 'boolean' }, 'simulate-failure': { type: 'boolean' }, 'retry-failed': { type: 'boolean' },
    fresh: { type: 'boolean' }, 'no-campaign': { type: 'boolean' }, llm: { type: 'boolean' }, 'base-url': { type: 'string' }, port: { type: 'string' }, 'interrupt-after': { type: 'string' }, limit: { type: 'string' }, iterations: { type: 'string' },
  },
});

const [cmd = 'help', arg] = positionals;
const db = await import('./core/db.js');
const { runBenchmark, slugify } = await import('./core/benchmark.js');
const { generateCampaign } = await import('./core/campaign.js');

function printSummary(summary, source) {
  console.log(`\nSource: ${source.toUpperCase()}${source === 'mock' ? '  (synthetic data, not a real measurement)' : ''}`);
  console.table(Object.values(summary).map((s) => ({
    provider: s.label, model: s.model, ok: `${s.ok}/${s.requests}`, 'err %': s.error_rate_pct, retried: s.retried_requests,
    'ttft p50': s.ttft_p50_ms, 'ttft p95': s.ttft_p95_ms, 'e2e p50': s.e2e_p50_ms, 'e2e p95': s.e2e_p95_ms,
    'tok/s': s.tokens_per_sec_mean, 'cost $': s.cost_total_usd ?? 'unknown', '$/1M tok': s.cost_per_1m_tokens_blended_usd ?? 'unknown',
  })));
}

try {
  if (cmd === 'run') {
    if (!v.model) throw new Error('--model <id> is required');
    const r = await runBenchmark({
      model: v.model, comp1: v.comp1, comp2: v.comp2, mock: v.mock, simulateFailure: v['simulate-failure'],
      retryFailed: v['retry-failed'], fresh: v.fresh, interruptAfter: v['interrupt-after'] ? +v['interrupt-after'] : null,
      limit: v.limit ? +v.limit : undefined, iterations: v.iterations ? +v.iterations : undefined,
    });
    printSummary(r.summary, r.source);
    console.log(`\nRun #${r.runId} ${r.status.toUpperCase()}  ${r.completed}/${r.total} requests, ${r.failed} failed`);
    console.log(`Raw results: ${r.rawPath}`);
    if (r.status === 'interrupted') console.log('Re-run the same command to resume where it stopped.');
    else if (!v['no-campaign']) {
      console.log('\nGenerating campaign...');
      const c = await generateCampaign({ slug: r.slug, mock: v.mock, llm: v.llm, baseUrl: v['base-url'] });
      if (c.limitation) console.log(`Note: ${c.limitation}`);
    }
    if (r.status === 'completed_with_errors') console.log('Re-run with --retry-failed to retry only the failed requests.');
  } else if (cmd === 'campaign') {
    if (!arg) throw new Error('usage: campaign <slug> [--mock] [--llm]');
    const c = await generateCampaign({ slug: slugify(arg), mock: v.mock, llm: v.llm, baseUrl: v['base-url'] });
    if (c.limitation) console.log(`Note: ${c.limitation}`);
  } else if (cmd === 'serve') {
    const { startServer } = await import('./server/app.js');
    startServer(v.port ? +v.port : undefined);
    await new Promise(() => {});                       // keep the process alive
  } else if (cmd === 'snapshot') {
    const { snapshot } = await import('./core/seed.js');
    console.log(`Snapshot saved to ${await snapshot(db.db)}/ - commit it to restore this data on an empty disk.`);
  } else if (cmd === 'list') {
    console.table(db.listRuns());
  } else if (cmd === 'reprice') {
    if (!arg) throw new Error('usage: reprice <slug>');
    const { repriceRun } = await import('./core/reprice.js');
    repriceRun(slugify(arg));
  } else if (cmd === 'report') {
    const run = db.latestCompletedRun(slugify(arg || ''));
    if (!run) throw new Error(`No completed run for "${arg}". Try: node src/cli.js list`);
    printSummary(JSON.parse(run.summary), run.source);
  } else {
    console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 7).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  }
} catch (e) {
  console.error(`\nError: ${e.message}`);
  process.exit(1);
}