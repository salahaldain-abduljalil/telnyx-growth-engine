// Express app: landing page, playground, campaign review, click tracking, conversion report, run API.
// Public:  /, /models/:slug, /raw/:slug, /assets/:slug/benchmark.png, /t/:code, /cta/:slug, POST /api/playground/:slug
// Admin (ADMIN_TOKEN, if set): /campaigns/:slug, /reports/:slug, simulate, approve, /api/runs
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as store from '../core/db.js';
import { runBenchmark, slugify } from '../core/benchmark.js';
import { generateCampaign, computeFacts, templateLanding } from '../core/campaign.js';
import { renderBenchmarkPng } from '../core/chartGenerator.js';
import { stream } from '../core/clients.js';
import * as V from './views.js';
import { RAW_DIR } from '../config/paths.js';
import { SEED_DIR } from '../core/seed.js';

const COOKIE_DAYS = 7;
const PLAYGROUND_MAX_TOKENS = 300;
const PLAYGROUND_MAX_PROMPT = 1000;
const telnyxTier = () => process.env.TELNYX_SERVICE_TIER || undefined;   // some Telnyx models only accept a non-default service tier
const telnyxBase = () => (process.env.TELNYX_BASE_URL || 'https://api.telnyx.com/v2/ai/openai').replace(/\/+$/, '');
const publicBase = (req) => (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');

// ---------------------------------------------------------------- small helpers
const parseCookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split(/=(.*)/s).slice(0, 2)).filter(([k]) => k));
function setCookie(req, res, name, value, { days = COOKIE_DAYS, strict = false } = {}) {
  res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${days * 86400}; HttpOnly; SameSite=${strict ? 'Strict' : 'Lax'}${req.secure ? '; Secure' : ''}`);
}
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/** Returns the visitor's session id, creating the cookie on first sight. */
function session(req, res) {
  let sid = parseCookies(req).sid;
  if (!sid || !/^[a-f0-9]{24}$/.test(sid)) { sid = crypto.randomBytes(12).toString('hex'); setCookie(req, res, 'sid', sid, { days: 30 }); req.cookies_sid = sid; }
  return sid;
}
/** Tracking code this visitor should be credited to for THIS model, or null (direct). Last touch wins. */
function attribution(req, slug) {
  const code = parseCookies(req).ref_code;
  if (!code) return null;
  const item = store.itemByCode(decodeURIComponent(code));
  return item && item.slug === slug ? item.tracking_code : null;
}
const track = (req, res, slug, type) => store.recordEvent({ slug, type, tracking_code: attribution(req, slug), session_id: req.cookies_sid || session(req, res) });

// ---------------------------------------------------------------- playground protection (in memory: resets on restart)
const hits = new Map();
const RPM = Number(process.env.PLAYGROUND_RPM || 5);
export function rateLimit(key, now = Date.now()) {
  const recent = (hits.get(key) || []).filter((t) => now - t < 60_000);
  if (recent.length >= RPM) { hits.set(key, recent); return { ok: false, retryAfter: Math.ceil((60_000 - (now - recent[0])) / 1000) }; }
  recent.push(now); hits.set(key, recent);
  return { ok: true };
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 60_000)) hits.delete(k); }, 60_000).unref();
const daily = { day: '', n: 0 };
const DAILY_CAP = Number(process.env.PLAYGROUND_DAILY_CAP || 300);   // protects the credits even if many IPs show up
function underDailyCap() { const d = new Date().toISOString().slice(0, 10); if (daily.day !== d) { daily.day = d; daily.n = 0; } return daily.n++ < DAILY_CAP; }

// ---------------------------------------------------------------- synthetic traffic (clearly labelled is_test=1)
export function simulateTraffic(slug) {
  const campaign = store.latestCampaign(slug);
  if (!campaign) throw new Error('no campaign');
  const batch = Date.now().toString(36);
  const events = []; const sessions = new Set();
  for (const item of store.getItems(campaign.id)) {
    const bias = 0.6 + Math.random() * 0.9;                                  // each post/reply gets its own quality
    const clicks = Math.round((item.kind === 'post' ? 70 : 30) * (0.6 + Math.random() * 0.9));
    for (let i = 0; i < clicks; i++) {
      const sid = `test-${batch}-${item.id}-${i}`; sessions.add(sid);
      const ev = (type) => events.push({ slug, type, tracking_code: item.tracking_code, session_id: sid, is_test: 1 });
      ev('click');
      if (Math.random() > 0.94) continue;                                    // bounced before the page loaded
      ev('page_view');
      const used = Math.random() < 0.22 * bias;
      if (used) { ev('playground_use'); if (Math.random() < 0.93) ev('inference_success'); }
      if (Math.random() < (used ? 0.16 : 0.035) * bias) ev('signup_click');
    }
  }
  store.recordEvents(events);
  return { events: events.length, sessions: sessions.size };
}

// ---------------------------------------------------------------- app
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === undefined ? false : (/^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY));
  const jobs = new Map();

  const admin = (req, res, next) => {
    const token = process.env.ADMIN_TOKEN;
    if (!token) {
      if (process.env.NODE_ENV === 'production') return res.status(503).type('text').send('ADMIN_TOKEN is not configured on this server, so admin pages are locked. Set ADMIN_TOKEN and restart.');
      return next();                                   // local development: open
    }
    const given = req.get('x-admin-token') || req.query.token || decodeURIComponent(parseCookies(req).admin || '');
    if (given && safeEq(given, token)) { if (req.query.token) setCookie(req, res, 'admin', token, { days: 1, strict: true }); return next(); }
    res.status(401).type('text').send('Admin token required. Open this page once with ?token=<ADMIN_TOKEN>, or send the x-admin-token header.');
  };

  const model = (slug) => {
    const run = store.latestCompletedRun(slug);
    if (!run) return null;
    return { run, summary: JSON.parse(run.summary), cfg: JSON.parse(run.config), campaign: store.latestCampaign(slug) };
  };
  const missing = (res, slug) => res.status(404).send(V.notFoundPage(`No completed benchmark for "${slug}". Run: node src/cli.js run --model <id>`));

  app.get('/api/health', (req, res) => res.json({ ok: true, models: store.latestModels().length }));
  app.get('/', (req, res) => res.send(V.indexPage(store.latestModels())));

  // ---- landing page: rendered only from stored results
  app.get('/models/:slug', (req, res) => {
    const m = model(req.params.slug); if (!m) return missing(res, req.params.slug);
    const landing = m.campaign?.landing ? JSON.parse(m.campaign.landing) : templateLanding(computeFacts(m.run));
    track(req, res, m.run.slug, 'page_view');
    res.send(V.landingPage({ slug: m.run.slug, run: m.run, summary: m.summary, cfg: m.cfg, landing, curl: V.curlSnippet({ model: m.run.model, baseUrl: telnyxBase(), serviceTier: telnyxTier() }), starter: V.starterApp({ model: m.run.model, baseUrl: telnyxBase(), serviceTier: telnyxTier() }) }));
  });

  app.get('/models/:slug/starter.js', (req, res) => {
    const m = model(req.params.slug); if (!m) return missing(res, req.params.slug);
    res.type('application/javascript').set('Content-Disposition', 'attachment; filename="starter.js"').send(V.starterApp({ model: m.run.model, baseUrl: telnyxBase(), serviceTier: telnyxTier() }));
  });

  app.get('/raw/:slug', (req, res) => {
    const m = model(req.params.slug); if (!m?.run.raw_path) return missing(res, req.params.slug);
    // raw_path may have been stored on another machine (Windows separators...): use only the file name.
    const base = path.basename(String(m.run.raw_path).replace(/\\/g, '/'));
    const file = [RAW_DIR, path.join(SEED_DIR, 'raw')]
      .map((d) => path.resolve(d, base))
      .find((f) => fs.existsSync(f));
    if (!file) return res.status(404).type('text').send('Raw file not found on this server.');

    res.type('application/json').set('Content-Disposition', `attachment; filename="${path.basename(file)}"`).sendFile(file);
  });

  app.get('/assets/:slug/benchmark.png', (req, res) => {
    const m = model(req.params.slug); if (!m) return missing(res, req.params.slug);
    const f = (m.cfg);
    res.type('image/png').set('Cache-Control', 'public, max-age=300').send(Buffer.from(renderBenchmarkPng(m.summary, { model: m.run.model, source: m.run.source, prompts: f.prompts, iterations: f.iterations, url: `${publicBase(req).replace(/^https?:\/\//, '')}/models/${m.run.slug}` })));
  });

  // ---- attribution
  app.get('/t/:code', (req, res) => {
    const item = store.itemByCode(req.params.code);
    if (!item) return res.redirect(302, '/');
    const sid = session(req, res);
    store.recordEvent({ slug: item.slug, type: 'click', tracking_code: item.tracking_code, session_id: sid });
    setCookie(req, res, 'ref_code', item.tracking_code);
    res.redirect(302, `/models/${item.slug}`);
  });

  app.get('/cta/:slug', (req, res) => {
    const m = model(req.params.slug); if (!m) return missing(res, req.params.slug);
    track(req, res, m.run.slug, 'signup_click');
    res.redirect(302, process.env.SIGNUP_URL || 'https://telnyx.com/sign-up');
  });

  // ---- playground: streams a real Telnyx Inference call (or a labelled mock stream when no key is configured)
  app.post('/api/playground/:slug', express.json({ limit: '8kb' }), async (req, res) => {
    const m = model(req.params.slug); if (!m) return res.status(404).json({ error: 'Unknown model.' });
    const prompt = String(req.body?.prompt ?? '').trim();
    if (!prompt) return res.status(400).json({ error: 'Enter a prompt first.' });
    if (prompt.length > PLAYGROUND_MAX_PROMPT) return res.status(400).json({ error: `Prompts are limited to ${PLAYGROUND_MAX_PROMPT} characters.` });
    const rl = rateLimit(req.ip);
    if (!rl.ok) return res.status(429).set('Retry-After', String(rl.retryAfter)).json({ error: `Limit is ${RPM} runs per minute. Try again in ${rl.retryAfter} seconds.`, retry_after_s: rl.retryAfter });
    if (!underDailyCap()) return res.status(429).json({ error: 'The playground reached its daily limit. Try again tomorrow, or get your own API key.' });

    const slug = m.run.slug;
    track(req, res, slug, 'playground_use');
    const live = !!process.env.TELNYX_API_KEY && (m.run.source === 'live' || process.env.PLAYGROUND_LIVE === '1');
    const provider = live
      ? { key: 'telnyx', model: m.run.model, baseUrl: telnyxBase(), apiKey: process.env.TELNYX_API_KEY, maxTokens: PLAYGROUND_MAX_TOKENS, serviceTier: telnyxTier() }
      : { key: 'telnyx', model: m.run.model, mock: { ttft: 190, tps: 95 } };

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    let tokens = 0;
    try {
      if (!live) send({ t: '[mock stream] ' });
      for await (const ev of stream(provider, { id: 'playground', category: 'coding', text: prompt }, { iteration: 0, attempt: 0 })) {
        if (ev.type === 'content') { tokens++; send({ t: ev.text }); }
      }
      if (tokens > 0) track(req, res, slug, 'inference_success');
      send({ done: true, mock: !live });
    } catch (e) {
      send({ error: e.status === 429 ? 'The inference provider is rate limiting. Try again shortly.' : `The model request failed (${e.status || e.name}). Try again.` });
    }
    res.end();
  });

  // ---- review + report: readable by anyone, controls (approve / simulate) only for the admin
  // PUBLIC_CONTROLS=1 opens approve / simulate / clear to everyone (demo mode). Starting benchmark runs (/api/runs, which spends
  // provider credits) always stays behind the admin token.
  const openControls = () => process.env.PUBLIC_CONTROLS === '1';
  const controls = (req, res, next) => (openControls() ? next() : admin(req, res, next));
  const viewer = (req, res, next) => {
    const token = process.env.ADMIN_TOKEN;
    req.openControls = openControls();
    const given = req.get('x-admin-token') || req.query.token || decodeURIComponent(parseCookies(req).admin || '');
    req.isAdmin = req.openControls || (token ? !!(given && safeEq(given, token)) : process.env.NODE_ENV !== 'production');
    if (req.isAdmin && token && req.query.token) setCookie(req, res, 'admin', token, { days: 1, strict: true });
    next();
  };
  app.get('/campaigns/:slug', viewer, (req, res) => {
    const m = model(req.params.slug);
    if (!m?.campaign) return res.status(404).send(V.notFoundPage('No campaign yet. Run: node src/cli.js campaign <slug>'));
    res.send(V.campaignPage({ slug: m.run.slug, run: m.run, campaign: m.campaign, items: store.getItems(m.campaign.id), isAdmin: req.isAdmin, openControls: req.openControls }));
  });

  app.post('/api/items/:id/approve', controls, (req, res) => {
    const item = store.getItem(Number(req.params.id));
    if (!item) return res.status(404).json({ error: 'Unknown item.' });
    if (item.source === 'mock') return res.status(409).json({ error: 'Items from mock benchmark data cannot be approved.' });
    store.setItemStatus(item.id, 'approved');
    res.json({ ok: true });
  });

  app.get('/reports/:slug', viewer, (req, res) => {
    const m = model(req.params.slug);
    if (!m?.campaign) return res.status(404).send(V.notFoundPage('No campaign yet, so there is nothing to attribute. Run: node src/cli.js campaign <slug>'));
    const slug = m.run.slug;
    res.send(V.reportPage({ slug, run: m.run, campaign: m.campaign, items: store.getItems(m.campaign.id), live: store.funnel(slug, false), test: store.funnel(slug, true), isAdmin: req.isAdmin, openControls: req.openControls }));
  });

  app.post('/api/reports/:slug/simulate', controls, (req, res) => {
    try { res.json(simulateTraffic(req.params.slug)); } catch { res.status(404).json({ error: 'Generate a campaign first.' }); }
  });
  app.delete('/api/reports/:slug/simulate', controls, (req, res) => res.json({ removed: store.clearTestEvents(req.params.slug) }));

  // ---- trigger a run over HTTP (same engine as the CLI). Jobs are tracked in memory; run state itself lives in SQLite.
  app.post('/api/runs', admin, express.json(), (req, res) => {
    const b = req.body || {};
    if (!b.model || typeof b.model !== 'string') return res.status(400).json({ error: 'model is required, e.g. {"model":"meta-llama/Llama-3.3-70B-Instruct","mock":true}' });
    const slug = slugify(b.model);
    if ([...jobs.values()].some((j) => j.slug === slug && j.status === 'running')) return res.status(409).json({ error: `A run for ${slug} is already in progress.` });
    const job = { id: crypto.randomUUID(), slug, status: 'running', log: [], started_at: new Date().toISOString() };
    jobs.set(job.id, job);
    const log = (m) => { job.log.push(m); if (job.log.length > 100) job.log.shift(); };
    (async () => {
      try {
        const r = await runBenchmark({ model: b.model, comp1: b.comp1, comp2: b.comp2, mock: !!b.mock, simulateFailure: !!b.simulateFailure, retryFailed: !!b.retryFailed, fresh: !!b.fresh, limit: b.limit, iterations: b.iterations, log });
        job.result = { run_id: r.runId, status: r.status, completed: r.completed, total: r.total, failed: r.failed, raw: r.rawPath };
        if (r.status !== 'interrupted' && !b.noCampaign) {
          const c = await generateCampaign({ slug: r.slug, mock: !!b.mock, llm: !!b.llm, baseUrl: b.baseUrl || publicBase(req), log });
          job.campaign_id = c.campaignId;
        }
        job.status = 'done';
      } catch (e) { job.status = 'failed'; job.error = e.message; }
    })();
    res.status(202).json({ job_id: job.id, slug, status_url: `/api/runs/${job.id}` });
  });
  app.get('/api/runs/:id', admin, (req, res) => {
    const j = jobs.get(req.params.id);
    j ? res.json({ ...j, log: j.log.slice(-15) }) : res.status(404).json({ error: 'Unknown job (jobs are kept in memory; check the run list or CLI).' });
  });

  app.use((req, res) => res.status(404).send(V.notFoundPage(`${req.path} does not exist.`)));
  app.use((err, req, res, next) => { console.error(err); res.status(500).send(V.notFoundPage('Something went wrong on the server. Check the server log.')); });
  return app;
}

export function startServer(port = Number(process.env.PORT || 3000)) {
  const app = createApp();
  if (process.env.NODE_ENV === 'production' && !process.env.ADMIN_TOKEN) console.warn('WARNING: ADMIN_TOKEN is not set: /campaigns, /reports and /api/runs are locked (503) until it is.');
  return app.listen(port, '0.0.0.0', () => console.log(`Growth Engine listening on http://localhost:${port}`));
}