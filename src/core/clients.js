// Two interchangeable stream implementations. Both are async generators yielding:
//   { type: 'content', text }                     one per streamed chunk
//   { type: 'usage', input, output }              token counts when the provider reports them
// The benchmark engine never knows which one it is talking to: swap by config only.
import { MAX_TOKENS, TEMPERATURE, TIMEOUT_MS } from '../config/providers.js';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class HttpError extends Error {
  constructor(status, message, retryAfterMs = null) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Retry on rate limits / transient upstream errors / network problems. Never on 4xx auth or bad-request. */
export const isRetryable = (err) =>
  err instanceof HttpError ? [429, 502, 503, 504].includes(err.status) : ['TypeError', 'TimeoutError', 'AbortError'].includes(err.name);

const parseRetryAfter = (v) => {
  if (!v) return null;
  const s = Number(v);
  return Number.isFinite(s) ? Math.min(s * 1000, 30_000) : null;
};

// ---------------------------------------------------------------- live (OpenAI-compatible SSE)
export async function* streamLive(p, prompt) {
  const send = () => fetch(`${p.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.apiKey}` },
    body: JSON.stringify({
      ...(p.extraBody || {}),   // per-provider extras (<PREFIX>_EXTRA_BODY); the core fields below always win
      model: p.model,
      messages: [{ role: 'user', content: prompt.text }],
      stream: true,
      // Ask for exact token usage in the final chunk. Not every provider documents this field. If a provider rejects it
      // (HTTP 400 naming it) we retry once without it and remember that for the rest of the run; STREAM_USAGE=0 omits it
      // from the start. Without usage, tokens are estimated at ~4 chars/token and flagged 'estimated' in the results.
      ...(p.noUsage || process.env.STREAM_USAGE === '0' ? {} : { stream_options: { include_usage: true } }),
      temperature: TEMPERATURE,
      max_tokens: p.maxTokens ?? MAX_TOKENS,
      ...(p.serviceTier ? { service_tier: p.serviceTier } : {}),   // e.g. Telnyx serves some models only on 'priority'
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  let res = await send();
  if (res.status === 400 && !p.noUsage) {
    const body = await res.text().catch(() => '');
    if (/stream_options|include_usage/i.test(body)) { p.noUsage = true; res = await send(); }
    else throw new HttpError(400, body.slice(0, 300));
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new HttpError(res.status, body.slice(0, 300), parseRetryAfter(res.headers.get('retry-after')));
  }

  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      if (j.error) throw new HttpError(Number(j.error.code) || 502, JSON.stringify(j.error).slice(0, 300));
      const text = j.choices?.[0]?.delta?.content;
      if (text) yield { type: 'content', text };
      if (j.usage) yield { type: 'usage', input: j.usage.prompt_tokens, output: j.usage.completion_tokens };
    }
  }
}

// ---------------------------------------------------------------- mock (deterministic, seeded)
const hash = (s) => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const mulberry32 = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const gauss = (rng) => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());

const MOCK_TOKENS = { coding: 230, reasoning: 170, json: 70, summarization: 90 };
// Mock runs MOCK_SPEED x faster than "real time" so demos finish in seconds. Numbers are synthetic either way.
export const SPEED = Number(process.env.MOCK_SPEED || 6);

// Prompts that fail permanently on competitor A during the first pass of a --simulate-failure run.
// (They succeed on a later resume, which demonstrates retry-after-failure.)
const PERMANENT_FAILS = new Set(['c02|2', 'c04|3']);

export async function* streamMock(p, prompt, ctx) {
  const rng = mulberry32(hash(`${p.key}|${prompt.id}|${ctx.iteration}|${ctx.attempt}`));

  if (ctx.simulateFailure && p.key === 'comp1') {
    if (ctx.resumes === 0 && PERMANENT_FAILS.has(`${prompt.id}|${ctx.iteration}`)) {
      await sleep(30);
      throw new HttpError(500, 'MOCK permanent upstream error');          // not retryable -> counted as error
    }
    if (rng() < 0.18) {
      await sleep(20);
      throw new HttpError(rng() < 0.5 ? 429 : 503, 'MOCK transient error', 150 / SPEED); // retry recovers
    }
  }

  await sleep((p.mock.ttft * Math.exp(0.3 * gauss(rng))) / SPEED);        // log-normal TTFT
  const tps = p.mock.tps * Math.exp(0.15 * gauss(rng));
  const total = Math.min(MAX_TOKENS, Math.round(MOCK_TOKENS[prompt.category] * (0.8 + 0.4 * rng())));
  for (let sent = 0; sent < total; sent += 4) {
    const n = Math.min(4, total - sent);
    if (sent > 0) await sleep((n * 1000) / tps / SPEED);
    yield { type: 'content', text: 'tok '.repeat(n) };
  }
  yield { type: 'usage', input: Math.ceil(prompt.text.length / 4) + 8, output: total };
}

export const stream = (p, prompt, ctx) => (p.mock ? streamMock(p, prompt, ctx) : streamLive(p, prompt));