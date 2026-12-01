// Ephemeral-disk fallback. Some hosts wipe the container disk on every restart/redeploy.
//  - `node src/cli.js snapshot`  copies the current DATA_DIR into ./seed (SQLite via the online backup API).
//  - On boot, if there is NO database yet and ./seed exists, it is restored into DATA_DIR.
// What survives: benchmark results, campaigns, tracking links, graphics.
// What does NOT: clicks/signups recorded after the snapshot. On a host with a persistent volume the seed is never used.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, DB_PATH } from '../config/paths.js';

export const SEED_DIR = process.env.SEED_DIR || 'seed';

export function restoreSeed() {
    const seedDb = path.join(SEED_DIR, 'engine.db');
    if (fs.existsSync(DB_PATH) || !fs.existsSync(seedDb)) return false;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    for (const f of fs.readdirSync(SEED_DIR)) fs.cpSync(path.join(SEED_DIR, f), path.join(DATA_DIR, f), { recursive: true });
    console.log(`[seed] empty data dir: restored snapshot from ${SEED_DIR}/ (events after the snapshot are not included)`);
    return true;
}

export async function snapshot(db) {
    fs.rmSync(SEED_DIR, { recursive: true, force: true });
    fs.mkdirSync(SEED_DIR, { recursive: true });
    await db.backup(path.join(SEED_DIR, 'engine.db'));          // consistent copy, WAL included
    for (const d of ['raw', 'assets']) if (fs.existsSync(path.join(DATA_DIR, d))) fs.cpSync(path.join(DATA_DIR, d), path.join(SEED_DIR, d), { recursive: true });
    const cf = path.join(DATA_DIR, 'conversations.json');
    if (fs.existsSync(cf)) fs.cpSync(cf, path.join(SEED_DIR, 'conversations.json'));
    return SEED_DIR;
}