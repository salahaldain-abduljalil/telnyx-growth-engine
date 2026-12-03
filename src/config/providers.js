// Providers, benchmark constants and pricing. Everything is env-driven: no keys or prices in code.

// Identical for every provider -> fair comparison.
export const MAX_TOKENS = 512;
export const TEMPERATURE = 0;
export const ITERATIONS = 3;
export const MAX_ATTEMPTS = 4;      // 1 try + 3 retries on 429/502/503/504/network errors
export const TIMEOUT_MS = 60_000;

/**
 * Optional pricing table (USD per 1M tokens). Add rows as you verify them:
 *   'telnyx:<model-id>': { in: 0.00, out: 0.00, source: 'https://...', checked: 'YYYY-MM-DD' }
 * Env vars (<PREFIX>_PRICE_IN / _OUT / _SOURCE) override the table.
 * If neither is set, cost is reported as UNKNOWN. We never guess a price.
 */
export const PRICING = {
  // Cloudflare Workers AI, fp8 build. Official table: $0.293 / 1M input, $2.253 / 1M output (26,668 / 204,805 neurons per 1M).
  'comp1:@cf/meta/llama-3.3-70b-instruct-fp8-fast': { in: 0.293, out: 2.253, source: 'https://developers.cloudflare.com/workers-ai/platform/pricing/', checked: '2026-12-02' },
  // Gemma 4 26B A4B. Cloudflare: same official table (page dated 2026-11-18). Telnyx: public inference price page lists the model but does
  // not say which service tier the row belongs to, so the tier is a caveat, not a fact. Telnyx Llama 3.3 70B has no input/output split on
  // its pricing page (only a blended $0.0006 / 1K tokens on the model page), so it is deliberately left unpriced rather than guessed.
  'comp1:@cf/google/gemma-4-26b-a4b-it': { in: 0.10, out: 0.30, source: 'https://developers.cloudflare.com/workers-ai/platform/pricing/', checked: '2026-12-03' },
  'telnyx:google/gemma-4-26b-a4b-it': { in: 0.13, out: 0.40, source: 'https://telnyx.com/pricing/inference-api (service tier not stated on the page)', checked: '2026-12-03' },
};

function resolvePrice(prefix, providerKey, model) {
  const e = process.env;
  if (e[`${prefix}_PRICE_IN`] && e[`${prefix}_PRICE_OUT`]) {
    return { in: +e[`${prefix}_PRICE_IN`], out: +e[`${prefix}_PRICE_OUT`], source: e[`${prefix}_PRICE_SOURCE`] || 'env (source not documented!)' };
  }
  return PRICING[`${providerKey}:${model}`] || null;
}

/**
 * <PREFIX>_EXTRA_BODY: JSON object merged into that provider's request body, e.g. to run both providers in the same mode:
 *   COMP1_EXTRA_BODY={"chat_template_kwargs":{"enable_thinking":false}}
 * Recorded with the run (extra_body), so the setting is visible next to the numbers. Core fields (model, messages, stream...) cannot be overridden.
 */
function parseExtra(prefix, raw) {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('must be a JSON object');
    return v;
  } catch (err) {
    throw new Error(`${prefix}_EXTRA_BODY is not valid JSON object: ${err.message}`);
  }
}

const MOCK_PRICE = (i, o) => ({ in: i, out: o, source: 'MOCK pricing - not real, for demo only' });

/**
 * Build the 3 providers for a run.
 * `comp1` / `comp2` are the comparable model IDs at each competitor (IDs differ per provider).
 */
export function buildProviders({ model, comp1, comp2, mock = false }) {
  const e = process.env;

  if (mock) {
    // Deterministic synthetic profiles (see clients.js). Clearly NOT real measurements.
    return [
      { key: 'telnyx', label: 'Telnyx',       model, mock: { ttft: 190, tps: 95 },  price: MOCK_PRICE(0.20, 0.60) },
      { key: 'comp1',  label: e.COMP1_NAME || 'Competitor A', model: comp1 || model, mock: { ttft: 260, tps: 82 },  price: MOCK_PRICE(0.30, 0.90) },
      { key: 'comp2',  label: e.COMP2_NAME || 'Competitor B', model: comp2 || model, mock: { ttft: 225, tps: 118 }, price: MOCK_PRICE(0.25, 0.75) },
    ];
  }

  const providers = [
    { key: 'telnyx', label: 'Telnyx', model, baseUrl: e.TELNYX_BASE_URL || 'https://api.telnyx.com/v2/ai/openai', apiKey: e.TELNYX_API_KEY, envs: ['TELNYX_API_KEY'], prefix: 'TELNYX', serviceTier: e.TELNYX_SERVICE_TIER || undefined, extraBody: parseExtra('TELNYX', e.TELNYX_EXTRA_BODY), notes: e.TELNYX_NOTES || undefined },
    { key: 'comp1', label: e.COMP1_NAME || 'Competitor A', model: comp1 || e.COMP1_MODEL, baseUrl: e.COMP1_BASE_URL, apiKey: e.COMP1_API_KEY, envs: ['COMP1_BASE_URL', 'COMP1_API_KEY', 'COMP1_MODEL or --comp1'], prefix: 'COMP1', serviceTier: e.COMP1_SERVICE_TIER || undefined, extraBody: parseExtra('COMP1', e.COMP1_EXTRA_BODY), notes: e.COMP1_NOTES || undefined },
    { key: 'comp2', label: e.COMP2_NAME || 'Competitor B', model: comp2 || e.COMP2_MODEL, baseUrl: e.COMP2_BASE_URL, apiKey: e.COMP2_API_KEY, envs: ['COMP2_BASE_URL', 'COMP2_API_KEY', 'COMP2_MODEL or --comp2'], prefix: 'COMP2', serviceTier: e.COMP2_SERVICE_TIER || undefined, extraBody: parseExtra('COMP2', e.COMP2_EXTRA_BODY), notes: e.COMP2_NOTES || undefined },
  ];

  // Telnyx + competitor A are required. Competitor B is OPTIONAL: when none of its settings are present it is left out
  // (a run with Telnyx + one competitor). A half-configured competitor B is still an error, so a typo is never silent.
  const hasAny = (p) => !!(p.apiKey || p.baseUrl || p.model);
  const active = providers.filter((p) => p.key !== 'comp2' || hasAny(p));
  const missing = active.filter((p) => !p.apiKey || !p.baseUrl || !p.model).map((p) => `${p.label}: need ${p.envs.join(', ')}`);
  if (missing.length) throw new Error(`Missing live credentials (use --mock to run without keys):\n  - ${missing.join('\n  - ')}`);

  return active.map((p) => ({ ...p, baseUrl: p.baseUrl.replace(/\/+$/, ''), price: resolvePrice(p.prefix, p.key, p.model) }));
}

/** Provider info that is safe to persist / publish (no keys). */
export const publicProvider = ({ key, label, model, baseUrl, price, serviceTier, extraBody, notes }) => ({ key, label, model, baseUrl: baseUrl || null, price, ...(serviceTier ? { service_tier: serviceTier } : {}), ...(extraBody ? { extra_body: extraBody } : {}), ...(notes ? { notes } : {}) });