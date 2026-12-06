// Shared helpers: HTTP fetching, name normalization, simple file storage.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// On Vercel only /tmp is writable (and it is wiped between cold starts), so the cache goes there.
export const DATA_DIR = process.env.VERCEL ? path.join(os.tmpdir(), 'ffa-data') : path.join(ROOT, 'data');

export const FANTASY_POSITIONS = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'];

// Statuses that mean a player will not play this week.
export const OUT_STATUSES = new Set(['Out', 'IR', 'PUP', 'Suspended', 'NA', 'Doubtful-Out', 'COV']);

export async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { Accept: 'application/json', 'User-Agent': 'fantasy-football-app/1.0', ...(options.headers || {}) },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`${res.status} ${res.statusText} from ${new URL(url).host}${body ? `: ${body.slice(0, 200)}` : ''}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// "Kenneth Walker III" -> "kenneth walker", "D.K. Metcalf" -> "dk metcalf"
export function normalizeName(name = '') {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[.'’`]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\b(jr|sr|ii|iii|iv|v)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Different sites spell a few team codes differently.
const TEAM_ALIASES = { WSH: 'WAS', JAC: 'JAX', LA: 'LAR', OAK: 'LV', SD: 'LAC', STL: 'LAR' };
export function normalizeTeam(abbr) {
  if (!abbr) return null;
  const up = String(abbr).toUpperCase();
  return TEAM_ALIASES[up] || up;
}

export async function readJsonFile(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(path.join(DATA_DIR, file), 'utf8'));
  } catch {
    return fallback;
  }
}

export async function writeJsonFile(file, value) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const target = path.join(DATA_DIR, file);
  const tmp = `${target}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2));
  await fs.rename(tmp, target);
}

export async function fileAgeMs(file) {
  try {
    const stat = await fs.stat(path.join(DATA_DIR, file));
    return Date.now() - stat.mtimeMs;
  } catch {
    return Infinity;
  }
}

export function round1(n) {
  return Math.round(n * 10) / 10;
}
