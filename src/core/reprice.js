// Re-compute cost for a finished live run from its stored token counts, using the documented PRICING table.
// No provider is called: latency and token numbers are untouched; only cost_usd, the per-1M prices and the summary change.
import fs from 'node:fs';
import path from 'node:path';
import { PRICING } from '../config/providers.js';
import { summarize } from './benchmark.js';
import * as store from './db.js';

const lookup = (key, model) => {
  const want = `${key}:${model}`.toLowerCase();
  const hit = Object.entries(PRICING).find(([k]) => k.toLowerCase() === want);
  return hit ? hit[1] : null;
};

export function repriceRun(slug, log = console.log) {
  const run = store.latestCompletedRun(slug);
  if (!run) throw new Error(`No completed run for "${slug}". Try: node src/cli.js list`);
  if (run.source !== 'live') throw new Error('Refusing to reprice a mock run: mock prices are synthetic.');
  const cfg = JSON.parse(run.config);
  // Explicit env prices (<PREFIX>_PRICE_IN/OUT) would have been used at run time; here only the documented table is used.
  cfg.providers = cfg.providers.map((p) => ({ ...p, price: lookup(p.key, p.model) || p.price || null }));

  const upd = store.db.prepare('UPDATE results SET cost_usd = ? WHERE id = ?');
  const results = store.getResults(run.id);
  store.db.transaction(() => {
    for (const r of results) {
      const p = cfg.providers.find((x) => x.key === r.provider);
      r.cost_usd = r.status === 'ok' && p?.price ? ((r.input_tokens || 0) * p.price.in + (r.output_tokens || 0) * p.price.out) / 1e6 : null;
      upd.run(r.cost_usd, r.id);
    }
  })();

  const summary = summarize(results, cfg.providers);
  store.db.prepare('UPDATE runs SET config = ?, summary = ? WHERE id = ?').run(JSON.stringify(cfg), JSON.stringify(summary), run.id);

  // Keep the raw, auditable file consistent with the database.
  let rawPath = run.raw_path;
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(rawPath, 'utf8')); } catch { /* fall through */ }
  if (raw) {
    raw.providers = cfg.providers; raw.summary = summary; raw.results = results;
    raw.repriced = { at: new Date().toISOString(), note: 'cost recomputed from stored token counts; latency and tokens unchanged' };
    fs.writeFileSync(rawPath, JSON.stringify(raw, null, 2));
  } else log(`Note: raw file not found at ${rawPath}; database updated only.`);

  for (const p of cfg.providers) {
    const s = summary[p.key];
    log(`  ${p.label.padEnd(12)} ${p.price ? `$${p.price.in} in / $${p.price.out} out per 1M  -> cost $${s.cost_total_usd}  (${p.price.source})` : 'price unknown -> cost reported as unknown'}`);
  }
  return summary;
}