// Campaign engine: benchmark results -> 3 X posts + graphic + ranked conversation replies, each with a tracking link.
// Design rule: NUMBERS come from code (computeFacts). The LLM only writes wording, and every number it writes
// is checked against the facts. Anything unsupported is rejected and replaced by a deterministic template.
// Nothing is ever posted automatically: every item is a draft for human review.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { PROMPTS } from '../config/prompts.js';
import * as store from './db.js';
import { writeBenchmarkPng } from './chartGenerator.js';
import { sleep } from './clients.js';
import { CONVERSATIONS_FILE } from '../config/paths.js';

const shortModel = (m) => m.split('/').pop();
const BASELINE_NUMBERS = ['1', '3', '20', '50', '60', '95', '180']; // p50 / p95 / 1M / method numbers

// ================================================================= noise + wording guards
// A gap smaller than this (% of the larger value) between Telnyx and the closest competitor is treated as run-to-run
// noise: we say "too close to call" instead of claiming a lead or a deficit. Defaults come from a calibration run where
// two providers served the SAME model (p50 TTFT differed ~14%, p95 E2E ~4%, tok/s ~0.5%). Re-measure on the real run.
const NOISE_PCT = { ttft: 15, tail: 5, tps: 2, code: 3, cost: 0 };

// Qualitative claims we cannot back with a number. The number guard cannot see these, so they are rejected by wording.
const BANNED = [/verified/i, /industry[- ]leading/i, /\bbest\b/i, /standard benchmarks?/i, /state[- ]of[- ]the[- ]art/i, /guarantee/i, /unmatched/i, /low[- ]latency/i];

// ================================================================= facts (all numbers originate here)
const METRICS = {
  ttft:  { key: 'ttft_p50_ms', lower: true,  unit: 'ms',    name: 'p50 time to first token' },
  tail:  { key: 'e2e_p95_ms', lower: true,  unit: 'ms',    name: 'p95 end-to-end latency' },
  tps:   { key: 'tokens_per_sec_mean', lower: false, unit: 'tok/s', name: 'output speed' },
  code:  { key: null,          lower: false, unit: 'tok/s', name: 'output speed on coding prompts' },
  cost:  { key: 'cost_per_1m_tokens_blended_usd', lower: true, unit: '$', name: 'blended cost per 1M tokens' },
};

export function computeFacts(run) {
  const summary = JSON.parse(run.summary);
  const cfg = JSON.parse(run.config);
  const results = store.getResults(run.id).filter((r) => r.status === 'ok');
  const keys = Object.keys(summary);

  const metrics = {};
  for (const [id, m] of Object.entries(METRICS)) {
    const values = Object.fromEntries(keys.map((k) => {
      if (id !== 'code') return [k, summary[k][m.key]];
      const t = results.filter((r) => r.provider === k && PROMPTS.find((p) => p.id === r.prompt_id)?.category === 'coding' && r.tokens_per_sec != null);
      return [k, t.length ? t.reduce((s, r) => s + r.tokens_per_sec, 0) / t.length : null];
    }));
    // A comparison is only valid if every provider has a value (e.g. all prices known).
    const complete = keys.every((k) => values[k] != null);
    const sorted = complete ? [...keys].sort((a, b) => (m.lower ? values[a] - values[b] : values[b] - values[a])) : [];
    // Gap to the closest competitor, and whether it is inside the noise floor for this metric.
    const others = keys.filter((k) => k !== 'telnyx');
    let gap = null, tied = false;
    if (complete && others.length) {
      const t = values.telnyx;
      const best = others.reduce((b, k) => ((m.lower ? values[k] < values[b] : values[k] > values[b]) ? k : b), others[0]);
      gap = (Math.abs(t - values[best]) / (Math.max(Math.abs(t), Math.abs(values[best])) || 1)) * 100;
      tied = gap < NOISE_PCT[id];
    }
    metrics[id] = { ...m, values, complete, order: sorted, rank: sorted.indexOf('telnyx') + 1 || null, gap_pct: gap, tied };
  }

  // Numbers an LLM may legitimately quote: observed values + improvements where Telnyx is actually better.
  const allowed = new Set([...BASELINE_NUMBERS, String(cfg.prompts), String(cfg.iterations), String(cfg.prompts * cfg.iterations), String(cfg.prompts * cfg.iterations * keys.length)]);
  for (const m of Object.values(metrics)) {
    if (!m.complete) continue;
    for (const v of Object.values(m.values)) [Math.round(v), v.toFixed(1), v.toFixed(2), v.toFixed(4)].forEach((x) => allowed.add(String(x)));
    const t = m.values.telnyx;
    for (const k of keys.filter((x) => x !== 'telnyx')) {
      const o = m.values[k];
      const better = m.lower ? t < o : t > o;
      if (!better) continue;
      const pct = (Math.abs(o - t) / (m.lower ? o : t)) * 100;
      [Math.round(pct), pct.toFixed(1)].forEach((x) => allowed.add(String(x)));
      const ratio = m.lower ? o / t : t / o;
      allowed.add(ratio.toFixed(1)); allowed.add(String(Math.round(ratio)));
    }
  }
  return { model: run.model, short: shortModel(run.model), source: run.source, cfg, labels: Object.fromEntries(keys.map((k) => [k, summary[k].label])), keys, metrics, allowed };
}

const fv = (m, v) => (m.unit === '$' ? `$${v.toFixed(2)}` : m.unit === 'ms' ? `${Math.round(v)}ms` : `${Math.round(v)} tok/s`);

/** "p50 time to first token: Telnyx 186ms, Competitor B 207ms, Competitor A 276ms" - all providers, never cherry-picked. */
const compare = (f, id) => {
  const m = f.metrics[id];
  return `${m.name}: ${m.order.map((k) => `${f.labels[k]} ${fv(m, m.values[k])}`).join(', ')}`;
};

// ================================================================= claim guard
export function checkClaims(text, f, { link = true, max = 280, compare = false, tied = false, disclose = false } = {}) {
  const stripped = text.replaceAll(f.model, '').replaceAll(f.short, '').replace(/\{\{LINK\}\}|https?:\/\/\S+/g, '');
  const bad = (stripped.match(/\d+(?:\.\d+)?/g) || []).filter((n) => !f.allowed.has(n) && !f.allowed.has(String(+n)));
  const len = text.replace('{{LINK}}', 'x'.repeat(23)).length;       // X counts any URL as 23 chars
  const problems = [];
  if (bad.length) problems.push(`unsupported numbers: ${bad.join(', ')}`);
  if (len > max) problems.push(`too long (${len}/${max})`);
  if (link && !text.includes('{{LINK}}')) problems.push('missing {{LINK}}');
  const banned = BANNED.filter((re) => re.test(text)).map((re) => re.source);
  if (banned.length) problems.push(`unsupported wording: ${banned.join(', ')}`);
  // No cherry-picking: a text that quotes Telnyx must name EVERY competitor, not just the flattering one.
  if (compare && !f.keys.filter((k) => k !== 'telnyx').every((k) => text.includes(f.labels[k]))) problems.push('does not name every competitor');
  // Replies go to people who did not ask for a vendor: the author must be identified as Telnyx.
  if (disclose && !/(we'?re|we are|i'?m|i am)\s+(with\s+|at\s+|from\s+)?telnyx|telnyx here/i.test(text)) problems.push('does not disclose that the author is Telnyx');
  // Inside the noise floor we must not claim a lead or a deficit ("too close to call" only).
  if (tied && /\b(not|n't|is|was|ranks?)\s+first\b(?!\s+token)|\b(faster|slower|leads?|leading|trails?|trailing|ahead|behind)\b/i.test(text)) problems.push('claims a lead or deficit inside the noise');
  return { ok: !problems.length, problems };
}

// ================================================================= templates (deterministic fallback, always claim-safe)
function templatePost(f, hook) {
  const m = f.metrics[hook.metric], me = m.values.telnyx, others = m.order.filter((k) => k !== 'telnyx');
  const n = f.cfg.prompts * f.cfg.iterations;
  const leads = Object.values(f.metrics).some((x) => x.complete && x.rank === 1 && !x.tied);   // does Telnyx lead anywhere?
  const lead = {
    latency: 'First tokens fast.', tail: 'Tail latency is what users actually feel.',
    cost: 'Unit economics matter at scale.', throughput: 'Coding workloads need speed.',
  }[hook.id];
  const candidates = m.tied
    ? [
        `Too close to call, ${f.short}, ${compare(f, hook.metric)}. The gaps are within our measured run-to-run noise. Method + raw data: {{LINK}}`,
        `${f.short} ${compare(f, hook.metric)}. Too close to call at this sample size. Raw data: {{LINK}}`,
      ]
    : m.rank === 1
    ? [
        `${lead} ${f.short}, ${m.name}: Telnyx ${fv(m, me)} vs ${others.map((k) => `${f.labels[k]} ${fv(m, m.values[k])}`).join(' and ')}. ${n} streamed requests per provider, raw data public. {{LINK}}`,
        `${f.short} ${m.name}: Telnyx ${fv(m, me)}, ${others.map((k) => `${f.labels[k]} ${fv(m, m.values[k])}`).join(', ')}. Method + raw data: {{LINK}}`,
      ]
    : leads
    ? [
        `Honest result, ${f.short}, ${compare(f, hook.metric)}. Telnyx is not first here. Full results, including where we do lead: {{LINK}}`,
        `${f.short} ${compare(f, hook.metric)}. Full results, incl. where we don't lead: {{LINK}}`,
      ]
    : [   // Telnyx leads nowhere in this run: never hint at a win that does not exist.
        `Honest result, ${f.short}, ${compare(f, hook.metric)}. Telnyx is not first here. Method and raw data, nothing filtered: {{LINK}}`,
        `${f.short} ${compare(f, hook.metric)}. Full method and raw data, unfiltered: {{LINK}}`,
      ];
  return candidates.find((t) => checkClaims(t, f).ok) || `${f.short} benchmark: full method and raw data, no cherry-picking: {{LINK}}`;
}

// Reply openers keyed to what the person is actually asking about; the metric shown matches that topic.
const REPLY_TOPICS = [
  { re: /rate.?limit|429|throttl/, lead: (f) => `Rate limits vary a lot by provider. If you're comparing options for ${f.short}, here is measured data.`, metric: 'ttft' },
  { re: /p95|p99|percentile|average|tail/, lead: () => 'Agreed, averages hide the pain. Tail numbers:', metric: 'tail' },
  { re: /cost|expensive|pric|bill|\$/, lead: () => 'On price:', metric: 'cost' },
  { re: /throughput|tokens\/s|tok\/s|speed|coding|completion/, lead: () => 'On throughput:', metric: 'tps' },
  { re: /ttft|first token|laggy|latency|voice|slow/, lead: () => 'On latency:', metric: 'ttft' },
];

/** `used` holds texts already chosen for this campaign, so two replies never come out identical. */
function templateReply(f, convo, used = new Set()) {
  const t = convo.text.toLowerCase();
  const topic = REPLY_TOPICS.find((x) => x.re.test(t) && f.metrics[x.metric].complete) || { lead: () => 'Relevant data point:', metric: 'ttft' };
  const id = topic.metric, lead = topic.lead(f);
  const candidates = [
    `${lead} ${f.short}, ${compare(f, id)}. Method + raw results, if useful (we're Telnyx): {{LINK}}`,
    `${lead} ${compare(f, id)}. Raw data (Telnyx here): {{LINK}}`,
    `${lead} Our measurements for ${f.short} (we're Telnyx), ${compare(f, id)}. Method is public: {{LINK}}`,
    `For what it's worth, ${f.short} measured by us, ${compare(f, id)}. We're Telnyx; method and raw data: {{LINK}}`,
  ].filter((x) => checkClaims(x, f, { disclose: true }).ok);
  const text = candidates.find((x) => !used.has(x)) || candidates[0] || `Public benchmark data for ${f.short}, method + raw results (Telnyx here): {{LINK}}`;
  return { text, metric: id };
}

// ================================================================= LLM (Telnyx Inference, non-streaming JSON)
async function llmJson({ system, user, model }) {
  const base = (process.env.TELNYX_BASE_URL || 'https://api.telnyx.com/v2/ai/openai').replace(/\/+$/, '');
  const tier = process.env.CAMPAIGN_MODEL ? process.env.CAMPAIGN_SERVICE_TIER : process.env.TELNYX_SERVICE_TIER;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.TELNYX_API_KEY}` },
        body: JSON.stringify({ model, stream: false, temperature: 0.7, max_tokens: 1400, ...(tier ? { service_tier: tier } : {}), messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = (await res.json()).choices?.[0]?.message?.content || '';
      return JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
    } catch (e) {
      if (attempt >= 1) throw e;
      await sleep(800 * 2 ** attempt);
    }
  }
}

const SYSTEM = `You write X (Twitter) copy for a developer-tools company. Audience: skeptical engineers.
Rules: use ONLY numbers from FACTS (never invent, round, or combine them). No hype words, no emojis, no hashtags.
Each text must be under 270 characters and contain the literal token {{LINK}} exactly once.
If Telnyx is not first on a metric, say so plainly. If a metric has within_noise=true, say the providers are too close to call and never claim a lead or a deficit on it.
Always name EVERY other provider from FACTS together with its value, never only the flattering one. Never write "verified", "best", "industry-leading", "low latency" or similar. Output JSON only.`;

// ================================================================= conversation discovery (authorized sources only)
const INTENT = ['slow', 'latency', 'laggy', 'ttft', 'time to first token', 'expensive', 'cost', 'pricing', 'rate limit', '429', 'timeout', 'alternative', 'switch', 'benchmark', 'tokens/s', 'throughput', 'which provider', 'which api', 'inference'];
const GENERIC_TOPIC = ['llm', 'inference', 'api', 'latency', 'model'];

export function scoreConversation(c, f, now = Date.now()) {
  const text = c.text.toLowerCase();
  const family = shortModel(f.model).toLowerCase().split(/[^a-z0-9.]+/).filter((x) => x.length >= 3 && !['instruct', 'chat', 'the'].includes(x));
  const famHits = family.filter((x) => text.includes(x)).length;
  const topic = Math.min(1, famHits / Math.max(1, Math.min(2, family.length)) + (GENERIC_TOPIC.some((g) => text.includes(g)) ? 0.4 : 0));
  const intent = Math.min(1, INTENT.filter((w) => text.includes(w)).length / 2);
  const engagement = Math.min(1, Math.log10(1 + (c.likes || 0) + 2 * (c.replies || 0)) / 3);
  const days = c.created_at ? (now - Date.parse(c.created_at)) / 86_400_000 : 14;
  const recency = Math.max(0, 1 - days / 14);
  const score = 0.45 * Math.min(1, topic) + 0.3 * intent + 0.15 * engagement + 0.1 * recency;
  return { score: +score.toFixed(3), breakdown: { topic: +Math.min(1, topic).toFixed(2), intent: +intent.toFixed(2), engagement: +engagement.toFixed(2), recency: +recency.toFixed(2) } };
}

async function searchX(f, token) {
  const family = shortModel(f.model).split(/[-_\s]/).slice(0, 2).join(' ');
  const queries = [`"${family}" (latency OR slow OR cost OR "rate limit" OR inference) -is:retweet lang:en`, `("time to first token" OR TTFT) LLM -is:retweet lang:en`];
  const out = [];
  for (const q of queries) {
    const url = `https://api.x.com/2/tweets/search/recent?${new URLSearchParams({ query: q, max_results: '25', 'tweet.fields': 'created_at,public_metrics', expansions: 'author_id', 'user.fields': 'username' })}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`X API ${res.status} (recent search needs a paid X API tier)`);
    const j = await res.json();
    const users = Object.fromEntries((j.includes?.users || []).map((u) => [u.id, u.username]));
    for (const t of j.data || []) out.push({ url: `https://x.com/${users[t.author_id] || 'i'}/status/${t.id}`, author: users[t.author_id] || 'unknown', text: t.text, likes: t.public_metrics?.like_count, replies: t.public_metrics?.reply_count, created_at: t.created_at });
  }
  return out;
}

// Mock fixtures: fabricated, flagged mock=true everywhere (UI badge). Includes weak matches so ranking/filtering is exercised.
const MOCK_CONVOS = [
  ['Our chat app feels laggy. TTFT on {m} is 900ms+ on our current provider. Anyone benchmarked inference providers?', 140, 31, 1],
  ['Switching inference APIs for {m} because of cost. Which provider gives the best price per 1M tokens right now?', 86, 22, 2],
  ['Hitting 429 rate limit errors constantly on our {m} deployment. Looking for an alternative API.', 40, 12, 1],
  ['Is there a fair public benchmark of tokens/s for {m}? Vendor numbers never match what I see.', 210, 45, 3],
  ['Time to first token is the only metric that matters for voice agents. Latency of the LLM inference API is killing us.', 95, 18, 2],
  ['Just shipped a coding assistant on {m}. Throughput on long completions is slower than I expected.', 33, 9, 4],
  ['Hot take: nobody publishes p95 latency for LLM APIs, only averages.', 310, 60, 5],
  ['Anyone running {m} in production? Curious about cost vs quality trade-offs.', 18, 7, 6],
  ['Beautiful sunset from my balcony tonight', 400, 12, 1],
  ['New JS framework just dropped, here we go again', 1200, 300, 2],
  ['Our API gateway timeout is 30s, LLM inference sometimes exceeds it. Ideas?', 12, 6, 8],
  ['Looking for tokens/s numbers on {m} for a throughput-sensitive batch job.', 9, 3, 9],
].map(([t, likes, replies, daysAgo], i) => ({ url: `https://x.com/mock_dev_${i + 1}/status/90000000000000${i + 10}`, author: `mock_dev_${i + 1}`, text: t, likes, replies, created_at: new Date(Date.now() - daysAgo * 86_400_000).toISOString(), mock: true }));

export async function discoverConversations(f, { mock, limit = 10, minScore = 0.25, log = console.log }) {
  let candidates = [], source, limitation = null;
  try {
    if (mock) { candidates = MOCK_CONVOS.map((c) => ({ ...c, text: c.text.replaceAll('{m}', f.short) })); source = 'mock fixtures'; }
    else if (process.env.X_BEARER_TOKEN) { candidates = await searchX(f, process.env.X_BEARER_TOKEN); source = 'X API v2 recent search'; }
    else if (fs.existsSync(CONVERSATIONS_FILE)) { candidates = JSON.parse(fs.readFileSync(CONVERSATIONS_FILE, 'utf8')); source = `${CONVERSATIONS_FILE} (manual import)`; }
    else limitation = 'No authorized discovery source configured: set X_BEARER_TOKEN (X API recent search, paid tier) or provide a conversations.json (in DATA_DIR) exported from an authorized source. Scraping X was not used because it is not an authorized method.';
  } catch (e) {
    limitation = `Discovery failed: ${e.message}. Provide conversations.json in DATA_DIR as a fallback.`;
  }
  const seen = new Set();
  const ranked = candidates.filter((c) => c.url && c.text && !seen.has(c.url) && seen.add(c.url))
    .map((c) => ({ ...c, ...scoreConversation(c, f) })).sort((a, b) => b.score - a.score);
  const qualified = ranked.filter((c) => c.score >= minScore).slice(0, limit);
  if (!limitation && qualified.length < limit) {
    limitation = candidates.length > qualified.length
      ? `Only ${qualified.length} of ${candidates.length} candidates from ${source} met the minimum relevance score (${minScore}); the rest were off-topic. ${limit} replies were requested.`
      : `Only ${qualified.length} candidate conversations were available from ${source}; ${limit} replies were requested. Add more conversations to the source to reach ${limit}.`;
  }
  log(`  discovery: ${qualified.length} conversations (${source || 'none'})${limitation ? ` - ${limitation}` : ''}`);
  return { conversations: qualified, limitation, source };
}


// ================================================================= landing page copy (headline + summary)
const WIN_PHRASE = { ttft: 'fastest first token', tail: 'lowest p95 latency', tps: 'highest output speed', cost: 'lowest cost per 1M tokens' };
const LANDING_IDS = ['ttft', 'tail', 'tps', 'cost'];

/** Deterministic copy tailored to the wins. Always claim-safe; used as the fallback for the LLM version. */
export function templateLanding(f) {
  const done = LANDING_IDS.filter((id) => f.metrics[id].complete);
  const ties = done.filter((id) => f.metrics[id].tied);
  const wins = done.filter((id) => f.metrics[id].rank === 1 && !f.metrics[id].tied);
  const losses = done.filter((id) => f.metrics[id].rank !== 1 && !f.metrics[id].tied);
  const n = f.cfg.prompts * f.cfg.iterations;
  const headline = wins.length
    ? `${f.short} on Telnyx: ${wins.slice(0, 2).map((id) => WIN_PHRASE[id]).join(' and ')}`
    : `${f.short} on Telnyx: the full benchmark, unfiltered`;
  const parts = [`We ran ${n} streamed requests per provider (${f.cfg.prompts} prompts × ${f.cfg.iterations} runs) against Telnyx and ${f.keys.length - 1 === 1 ? 'one other inference provider' : `${f.keys.length - 1} other inference providers`}.`];
  if (f.metrics.ttft.complete) parts.push(`Median time to first token: ${f.metrics.ttft.order.map((k) => `${f.labels[k]} ${fv(f.metrics.ttft, f.metrics.ttft.values[k])}`).join(', ')}.`);
  if (losses.length) parts.push(`Telnyx is not first on ${losses.map((id) => METRICS[id].name).join(', ')}; every number is below.`);
  if (ties.length) parts.push(`On ${ties.map((id) => METRICS[id].name).join(', ')}, Telnyx and the closest competitor are within run-to-run noise.`);
  return { headline, summary: parts.join(' '), generator: 'template' };
}

const SYSTEM_LANDING = `You write landing page copy for a developer-tools company. Audience: skeptical engineers.
Rules: use ONLY numbers from FACTS. No hype words, no emojis. Never claim Telnyx is best on a metric where its telnyx_rank is not 1.
If a metric has within_noise=true, say the providers are too close to call. The summary must name EVERY other provider with its value, never only the flattering one. Never write "verified", "best", "industry-leading", "low latency" or "standard benchmarks".
Headline: max 90 characters. Summary: 2-3 sentences, max 400 characters. Output JSON only: {"headline":"...","summary":"..."}`;

export async function buildLanding(f, { llm = false, model, log = console.log } = {}) {
  const fallback = templateLanding(f);
  if (!llm) return fallback;
  try {
    const facts = Object.fromEntries(Object.entries(f.metrics).filter(([, m]) => m.complete).map(([id, m]) => [id, { metric: m.name, values: Object.fromEntries(m.order.map((k) => [f.labels[k], fv(m, m.values[k])])), telnyx_rank: m.rank, within_noise: m.tied }]));
    const r = await llmJson({ model, system: SYSTEM_LANDING, user: `MODEL: ${f.short}\nFACTS: ${JSON.stringify(facts)}` });
    const h = r.headline ? checkClaims(r.headline, f, { link: false, max: 90 }) : { ok: false, problems: ['empty headline'] };
    const s = r.summary ? checkClaims(r.summary, f, { link: false, max: 420, compare: true }) : { ok: false, problems: ['empty summary'] };
    if (h.ok && s.ok) return { headline: r.headline, summary: r.summary, generator: 'llm' };
    log(`  rejected LLM landing copy: ${[...h.problems, ...s.problems].join('; ')} -> template`);
  } catch (e) { log(`  LLM landing copy unavailable (${e.message}); using template.`); }
  return fallback;
}

// ================================================================= tracking codes
export function newTrackingCode() {
  return crypto.randomBytes(6).toString('base64url').replace(/[-_]/g, 'x').slice(0, 8).toLowerCase();
}

// ================================================================= orchestration
const HOOKS = (f) => [
  { id: 'latency', metric: 'ttft', angle: 'Time-to-first-token' },
  f.metrics.cost.complete
    ? { id: 'cost', metric: 'cost', angle: 'Unit economics' }
    : { id: 'tail', metric: 'tail', angle: 'Tail latency (p95)' },   // cost unknown -> never invent it; use p95 instead
  { id: 'throughput', metric: f.metrics.code.complete ? 'code' : 'tps', angle: 'Code / throughput' },
];

/** opts: { slug, mock, llm (bool), baseUrl, log } */
export async function generateCampaign({ slug, mock = false, llm = false, baseUrl, log = console.log }) {
  const run = store.latestCompletedRun(slug);
  if (!run) throw new Error(`No completed benchmark run for "${slug}". Run: node src/cli.js run --model <id>`);
  const base = (baseUrl || process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
  const f = computeFacts(run);
  const useLlm = llm && !!process.env.TELNYX_API_KEY;
  const copyModel = process.env.CAMPAIGN_MODEL || run.model;
  const factsForLlm = Object.fromEntries(Object.entries(f.metrics).filter(([, m]) => m.complete).map(([id, m]) => [id, { metric: m.name, values: Object.fromEntries(m.order.map((k) => [f.labels[k], fv(m, m.values[k])])), telnyx_rank: m.rank, within_noise: m.tied }]));

  // ---- 1. posts
  const hooks = HOOKS(f);
  let llmPosts = {};
  if (useLlm) {
    try {
      const r = await llmJson({ model: copyModel, system: SYSTEM, user: `MODEL: ${f.short}\nFACTS: ${JSON.stringify(factsForLlm)}\nWrite 3 posts, one per hook, each with a distinct angle. Hooks: ${hooks.map((h) => `${h.id} (use fact "${h.metric}")`).join('; ')}.\nReturn {"posts":[{"hook":"<id>","text":"..."}]}`, });
      llmPosts = Object.fromEntries((r.posts || []).map((p) => [p.hook, p.text]));
    } catch (e) { log(`  LLM unavailable (${e.message}); using templates.`); }
  }

  const items = [];
  for (const h of hooks) {
    let text = llmPosts[h.id], gen = 'llm';
    const check = text ? checkClaims(text, f, { compare: true, tied: f.metrics[h.metric].tied }) : { ok: false, problems: ['no llm output'] };
    if (!check.ok) {
      if (text) log(`  rejected LLM post "${h.id}": ${check.problems.join('; ')} -> template`);
      else if (useLlm) log(`  LLM returned no text for post "${h.id}" -> template`);
      text = templatePost(f, h); gen = 'template';
    }
    items.push({ kind: 'post', hook: h.id, raw: text, generator: gen, meta: { angle: h.angle, metric: h.metric, telnyx_rank: f.metrics[h.metric].rank, media: h.id === 'latency' ? 'benchmark.png' : null } });
  }

  // ---- 2. conversations + replies
  const { conversations, limitation, source: discoverySource } = await discoverConversations(f, { mock, log });
  let llmReplies = {};
  if (useLlm && conversations.length) {
    try {
      const r = await llmJson({ model: copyModel, system: SYSTEM + '\nReplies must be genuinely helpful to the person, not promotional. Every reply MUST contain the exact phrase "we\'re Telnyx" and MUST name every other provider from FACTS together with its value (the guard rejects a reply that omits either). Tie the reply to what the person actually wrote and use one metric relevant to it.', user: `MODEL: ${f.short}\nFACTS: ${JSON.stringify(factsForLlm)}\nCONVERSATIONS: ${JSON.stringify(conversations.map((c, i) => ({ id: i, text: c.text })))}\nReturn {"replies":[{"id":<number>,"text":"..."}]}` });
      llmReplies = Object.fromEntries((r.replies || []).map((p) => [p.id, p.text]));
    } catch (e) { log(`  LLM replies unavailable (${e.message}); using templates.`); }
  }
  const usedReplies = new Set();
  conversations.forEach((c, i) => {
    let text = llmReplies[i], gen = 'llm', metric = null;
    const check = text ? checkClaims(text, f, { compare: true, disclose: true }) : { ok: false, problems: [] };
    if (!check.ok || usedReplies.has(text)) {
      if (text) log(`  rejected LLM reply #${i + 1}: ${check.problems.join('; ') || 'duplicate'} -> template`);
      else if (useLlm) log(`  LLM returned no text for reply #${i + 1} -> template`);
      const t = templateReply(f, c, usedReplies); text = t.text; metric = t.metric; gen = 'template';
    }
    usedReplies.add(text);
    items.push({ kind: 'reply', hook: null, raw: text, generator: gen, meta: { conversation_url: c.url, author: c.author, conversation_text: c.text, score: c.score, breakdown: c.breakdown, metric, mock: !!c.mock, discovery_source: discoverySource } });
  });

  // ---- 3. persist: graphic, campaign row, items with unique tracking codes
  const png = writeBenchmarkPng(slug, JSON.parse(run.summary), { model: run.model, source: run.source, prompts: f.cfg.prompts, iterations: f.cfg.iterations, url: `${base.replace(/^https?:\/\//, '')}/models/${slug}` });
  const landing = await buildLanding(f, { llm: useLlm, model: copyModel, log });
  const campaignId = store.createCampaign({ slug, run_id: run.id, source: run.source, generator: useLlm ? `llm:${copyModel}` : 'template', limitation, base_url: base, png_path: png, landing: JSON.stringify(landing) });
  for (const it of items) {
    const code = newTrackingCode();
    store.addItem({ campaign_id: campaignId, kind: it.kind, hook: it.hook, generator: it.generator, tracking_code: code, text: it.raw.replace('{{LINK}}', `${base}/t/${code}`), meta: { ...it.meta, tracking_url: `${base}/t/${code}` } });
  }
  log(`Campaign #${campaignId} for ${slug}: ${items.filter((i) => i.kind === 'post').length} posts, ${conversations.length} replies, graphic ${png}`);
  return { campaignId, posts: 3, replies: conversations.length, limitation, png, generator: useLlm ? 'llm' : 'template' };
}