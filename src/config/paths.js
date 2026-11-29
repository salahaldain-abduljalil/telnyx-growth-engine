// All writable state lives under DATA_DIR (default ./data). In production, mount a persistent volume there.
import path from 'node:path';

export const DATA_DIR = process.env.DATA_DIR || 'data';
export const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'engine.db');
export const RAW_DIR = path.join(DATA_DIR, 'raw');
export const ASSETS_DIR = path.join(DATA_DIR, 'assets');
export const CONVERSATIONS_FILE = path.join(DATA_DIR, 'conversations.json');
