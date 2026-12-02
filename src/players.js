// Master player index. Sleeper's player database is the backbone: every player in the app
// is identified by their Sleeper player_id, and ESPN/Yahoo players are matched onto it.
import { fetchJson, normalizeName, normalizeTeam, readJsonFile, writeJsonFile, fileAgeMs, FANTASY_POSITIONS } from './util.js';

const CACHE_FILE = 'players.json';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

let players = null; // { [id]: player }
let byNamePos = new Map(); // "name|POS" -> [ids]
let byName = new Map(); // "name" -> [ids]
let byEspnId = new Map();
let byYahooId = new Map();
let defByTeam = new Map(); // "KC" -> "KC"
let loading = null;

function slim(p, id) {
  const pos = p.position === 'DEF' ? 'DEF' : (p.fantasy_positions || []).find((x) => FANTASY_POSITIONS.includes(x)) || p.position;
  return {
    id,
    name: p.full_name || `${p.first_name || ''} ${p.last_name || ''}`.trim(),
    pos,
    team: normalizeTeam(p.team),
    injury: p.injury_status || null,
    espnId: p.espn_id ? String(p.espn_id) : null,
    yahooId: p.yahoo_id ? String(p.yahoo_id) : null,
    age: p.age || null,
    yearsExp: p.years_exp ?? null,
  };
}

async function downloadPlayers() {
  console.log('[players] downloading Sleeper player database (one time per day)...');
  const raw = await fetchJson('https://api.sleeper.app/v1/players/nfl');
  const out = {};
  for (const [id, p] of Object.entries(raw)) {
    const pos = p.position;
    if (!FANTASY_POSITIONS.includes(pos) && !(p.fantasy_positions || []).some((x) => FANTASY_POSITIONS.includes(x))) continue;
    // Keep active players and anyone on a team; drop long-retired players.
    if (!p.active && !p.team) continue;
    out[id] = slim(p, id);
  }
  await writeJsonFile(CACHE_FILE, out);
  console.log(`[players] cached ${Object.keys(out).length} players`);
  return out;
}

function push(map, key, id) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(id);
}

function buildIndexes() {
  byNamePos = new Map();
  byName = new Map();
  byEspnId = new Map();
  byYahooId = new Map();
  defByTeam = new Map();
  for (const p of Object.values(players)) {
    const n = normalizeName(p.name);
    push(byNamePos, `${n}|${p.pos}`, p.id);
    push(byName, n, p.id);
    if (p.espnId) byEspnId.set(p.espnId, p.id);
    if (p.yahooId) byYahooId.set(p.yahooId, p.id);
    if (p.pos === 'DEF') defByTeam.set(normalizeTeam(p.id), p.id);
  }
}

export async function loadPlayers({ force = false } = {}) {
  if (players && !force) return players;
  if (loading) return loading;
  loading = (async () => {
    let data = null;
    if (!force && (await fileAgeMs(CACHE_FILE)) < MAX_AGE_MS) data = await readJsonFile(CACHE_FILE, null);
    if (!data) {
      try {
        data = await downloadPlayers();
      } catch (err) {
        // Offline? fall back to a stale cache if we have one.
        data = await readJsonFile(CACHE_FILE, null);
        if (!data) throw err;
        console.warn('[players] using stale cache:', err.message);
      }
    }
    players = data;
    buildIndexes();
    loading = null;
    return players;
  })();
  try {
    return await loading;
  } finally {
    loading = null;
  }
}

export function getPlayer(id) {
  return players?.[id] || null;
}

export function allPlayers() {
  return Object.values(players || {});
}

/**
 * Match a player from another site onto a Sleeper id.
 * Tries site ids first, then name + position (+ team to break ties), then name alone.
 */
export function matchPlayer({ name, pos, team, espnId, yahooId }) {
  if (!players) return null;
  if (espnId && byEspnId.has(String(espnId))) return byEspnId.get(String(espnId));
  if (yahooId && byYahooId.has(String(yahooId))) return byYahooId.get(String(yahooId));
  const t = normalizeTeam(team);
  if (pos === 'DEF') return t ? defByTeam.get(t) || null : null;
  const n = normalizeName(name);
  const pick = (ids) => {
    if (!ids || ids.length === 0) return null;
    if (ids.length === 1) return ids[0];
    const sameTeam = ids.filter((id) => players[id].team === t);
    if (sameTeam.length >= 1) return sameTeam[0];
    const onTeam = ids.filter((id) => players[id].team);
    return (onTeam[0] || ids[0]) ?? null;
  };
  return pick(byNamePos.get(`${n}|${pos}`)) || pick(byName.get(n));
}

export function searchPlayers(query, limit = 15) {
  const q = normalizeName(query);
  if (!q || !players) return [];
  const results = [];
  for (const p of Object.values(players)) {
    const n = normalizeName(p.name);
    if (!n.includes(q)) continue;
    // Prefer starts-with matches and players currently on a team.
    const score = (n.startsWith(q) ? 0 : 1) + (n.split(' ').some((w) => w.startsWith(q)) ? 0 : 1) + (p.team ? 0 : 2);
    results.push({ p, score });
  }
  results.sort((a, b) => a.score - b.score || a.p.name.localeCompare(b.p.name));
  return results.slice(0, limit).map((r) => r.p);
}
