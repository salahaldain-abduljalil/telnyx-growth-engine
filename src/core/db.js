// SQLite persistence. One file, synchronous, easy to inspect: `sqlite3 data/engine.db`
// Campaign + attribution tables are added in Steps 3-4 in this same file.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const DB_PATH = process.env.DB_PATH || 'data/engine.db';
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  slug        TEXT NOT NULL,
  model       TEXT NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('mock','live')),  -- never mix mock with live
  status      TEXT NOT NULL,   -- running | interrupted | completed | completed_with_errors
  config      TEXT NOT NULL,   -- JSON, keys never stored
  resumes     INTEGER NOT NULL DEFAULT 0,
  raw_path    TEXT,
  summary     TEXT,            -- JSON
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS results (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id        INTEGER NOT NULL REFERENCES runs(id),
  provider      TEXT NOT NULL,       -- telnyx | comp1 | comp2
  prompt_id     TEXT NOT NULL,
  iteration     INTEGER NOT NULL,
  status        TEXT NOT NULL,       -- ok | error
  http_status   INTEGER,
  error         TEXT,
  attempts      INTEGER NOT NULL,    -- >1 means retries happened
  ttft_ms       REAL,
  e2e_ms        REAL,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  usage_source  TEXT,                -- reported | estimated
  tokens_per_sec REAL,
  cost_usd      REAL,                -- NULL when pricing is unknown (never guessed)
  output_text   TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (run_id, provider, prompt_id, iteration)   -- idempotency key
);

-- Step 3: campaigns (one per generation; regenerate = new row) and their reviewable items
CREATE TABLE IF NOT EXISTS campaigns (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  slug        TEXT NOT NULL,
  run_id      INTEGER NOT NULL REFERENCES runs(id),
  source      TEXT NOT NULL,        -- mock | live (inherited from the benchmark run)
  generator   TEXT NOT NULL,        -- llm:<model> | template
  limitation  TEXT,                 -- why fewer than 10 conversations qualified, if so
  base_url    TEXT NOT NULL,
  png_path    TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS items (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id   INTEGER NOT NULL REFERENCES campaigns(id),
  kind          TEXT NOT NULL CHECK (kind IN ('post','reply')),
  hook          TEXT,
  text          TEXT NOT NULL,      -- final text with the tracking URL already inserted
  tracking_code TEXT NOT NULL UNIQUE,
  generator     TEXT NOT NULL,      -- llm | template (per item, since validation can fall back)
  status        TEXT NOT NULL DEFAULT 'draft',   -- draft | approved (nothing is ever auto-published)
  meta          TEXT,               -- JSON: conversation url/author/score/rationale, media flag...
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

const q = {
  createRun: db.prepare(`INSERT INTO runs (slug, model, source, status, config) VALUES (@slug,@model,@source,'running',@config)`),
  getRun: db.prepare(`SELECT * FROM runs WHERE id = ?`),
  setStatus: db.prepare(`UPDATE runs SET status=@status, finished_at=CASE WHEN @status IN ('completed','completed_with_errors') THEN datetime('now') ELSE finished_at END WHERE id=@id`),
  finish: db.prepare(`UPDATE runs SET status=@status, raw_path=@raw_path, summary=@summary, finished_at=datetime('now') WHERE id=@id`),
  bump: db.prepare(`UPDATE runs SET resumes = resumes + 1 WHERE id = ?`),
  upsert: db.prepare(`
    INSERT INTO results (run_id, provider, prompt_id, iteration, status, http_status, error, attempts, ttft_ms, e2e_ms,
                         input_tokens, output_tokens, usage_source, tokens_per_sec, cost_usd, output_text)
    VALUES (@run_id,@provider,@prompt_id,@iteration,@status,@http_status,@error,@attempts,@ttft_ms,@e2e_ms,
            @input_tokens,@output_tokens,@usage_source,@tokens_per_sec,@cost_usd,@output_text)
    ON CONFLICT (run_id, provider, prompt_id, iteration) DO UPDATE SET
      status=excluded.status, http_status=excluded.http_status, error=excluded.error, attempts=excluded.attempts,
      ttft_ms=excluded.ttft_ms, e2e_ms=excluded.e2e_ms, input_tokens=excluded.input_tokens,
      output_tokens=excluded.output_tokens, usage_source=excluded.usage_source,
      tokens_per_sec=excluded.tokens_per_sec, cost_usd=excluded.cost_usd, output_text=excluded.output_text`),
  results: db.prepare(`SELECT * FROM results WHERE run_id = ? ORDER BY id`),
  statuses: db.prepare(`SELECT provider, prompt_id, iteration, status FROM results WHERE run_id = ?`),
  delErrors: db.prepare(`DELETE FROM results WHERE run_id = ? AND status = 'error'`),
  resumable: db.prepare(`SELECT * FROM runs WHERE slug=? AND source=? AND status IN ('running','interrupted') ORDER BY id DESC LIMIT 1`),
  resumableErr: db.prepare(`SELECT * FROM runs WHERE slug=? AND source=? AND status IN ('running','interrupted','completed_with_errors') ORDER BY id DESC LIMIT 1`),
  latest: db.prepare(`SELECT * FROM runs WHERE slug=? AND status IN ('completed','completed_with_errors') ORDER BY id DESC LIMIT 1`),
  createCampaign: db.prepare(`INSERT INTO campaigns (slug, run_id, source, generator, limitation, base_url, png_path) VALUES (@slug,@run_id,@source,@generator,@limitation,@base_url,@png_path)`),
  latestCampaign: db.prepare(`SELECT * FROM campaigns WHERE slug=? ORDER BY id DESC LIMIT 1`),
  addItem: db.prepare(`INSERT INTO items (campaign_id, kind, hook, text, tracking_code, generator, meta) VALUES (@campaign_id,@kind,@hook,@text,@tracking_code,@generator,@meta)`),
  items: db.prepare(`SELECT * FROM items WHERE campaign_id=? ORDER BY kind ASC, id`),
  itemByCode: db.prepare(`SELECT items.*, campaigns.slug, campaigns.source FROM items JOIN campaigns ON campaigns.id = items.campaign_id WHERE tracking_code=?`),
  setItemStatus: db.prepare(`UPDATE items SET status=? WHERE id=?`),
  list: db.prepare(`SELECT id, slug, model, source, status, resumes, created_at, finished_at FROM runs ORDER BY id DESC LIMIT 50`),
};

export const createRun = (r) => q.createRun.run({ ...r, config: JSON.stringify(r.config) }).lastInsertRowid;
export const getRun = (id) => q.getRun.get(id);
export const setRunStatus = (id, status) => q.setStatus.run({ id, status });
export const finishRun = (id, status, raw_path, summary) => q.finish.run({ id, status, raw_path, summary: JSON.stringify(summary) });
export const bumpResumes = (id) => q.bump.run(id);
export const saveResult = (run_id, r) => q.upsert.run({ run_id, http_status: null, error: null, ttft_ms: null, e2e_ms: null,
  input_tokens: null, output_tokens: null, usage_source: null, tokens_per_sec: null, cost_usd: null, output_text: null, ...r });
export const getResults = (run_id) => q.results.all(run_id);
export const deleteErrorRows = (run_id) => q.delErrors.run(run_id);
export const findResumableRun = (slug, source, includeErrored) => (includeErrored ? q.resumableErr : q.resumable).get(slug, source);
export const latestCompletedRun = (slug) => q.latest.get(slug);
export const listRuns = () => q.list.all();

/** Set of "provider|prompt|iteration" keys that already have an OK result (skip these on resume). */
export const doneKeys = (run_id) =>
  new Set(q.statuses.all(run_id).filter((r) => r.status === 'ok').map((r) => `${r.provider}|${r.prompt_id}|${r.iteration}`));
export const failedCount = (run_id) => q.statuses.all(run_id).filter((r) => r.status === 'error').length;

// ---- campaigns (Step 3)
export const createCampaign = (c) => q.createCampaign.run({ limitation: null, png_path: null, ...c }).lastInsertRowid;
export const latestCampaign = (slug) => q.latestCampaign.get(slug);
export const addItem = (i) => q.addItem.run({ hook: null, ...i, meta: JSON.stringify(i.meta || {}) }).lastInsertRowid;
export const getItems = (campaign_id) => q.items.all(campaign_id).map((r) => ({ ...r, meta: JSON.parse(r.meta || '{}') }));
export const itemByCode = (code) => { const r = q.itemByCode.get(code); return r && { ...r, meta: JSON.parse(r.meta || '{}') }; };
export const setItemStatus = (id, status) => q.setItemStatus.run(status, id);
