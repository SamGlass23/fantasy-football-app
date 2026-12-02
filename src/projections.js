// Pulls projections from Sleeper and ESPN, maps them onto Sleeper ids,
// and blends them into one number per player.
import { fetchJson, normalizeTeam, round1 } from './util.js';
import { loadPlayers, matchPlayer, getPlayer } from './players.js';

const CACHE_MS = 30 * 60 * 1000;
const cache = new Map(); // key -> { at, data }

const ESPN_BASE = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl';
export const ESPN_POSITIONS = { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K', 16: 'DEF' };
export const ESPN_TEAMS = {
  1: 'ATL', 2: 'BUF', 3: 'CHI', 4: 'CIN', 5: 'CLE', 6: 'DAL', 7: 'DEN', 8: 'DET', 9: 'GB', 10: 'TEN',
  11: 'IND', 12: 'KC', 13: 'LV', 14: 'LAR', 15: 'MIA', 16: 'MIN', 17: 'NE', 18: 'NO', 19: 'NYG', 20: 'NYJ',
  21: 'PHI', 22: 'ARI', 23: 'PIT', 24: 'LAC', 25: 'SF', 26: 'SEA', 27: 'TB', 28: 'WAS', 29: 'CAR', 30: 'JAX',
  33: 'BAL', 34: 'HOU',
};

// How much each source counts in the blend. Sources that are missing for a player are skipped.
export const SOURCE_WEIGHTS = { sleeper: 1, espn: 1 };

async function cached(key, fn, maxAge = CACHE_MS) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < maxAge) return hit.data;
  const data = await fn();
  cache.set(key, { at: Date.now(), data });
  return data;
}

/**
 * Actual fantasy points scored in a week, from Sleeper's stat feed.
 * Returns { [sleeperId]: { ppr, half, std, opponent } } for players who recorded stats.
 * Finished weeks never change, so they are cached much longer than the live week.
 */
export async function getActuals(season, week, { finished = false } = {}) {
  await loadPlayers();
  return cached(`actual:${season}:${week}`, async () => {
    const rows = await fetchJson(`https://api.sleeper.app/stats/nfl/${season}/${week}?season_type=regular&${SLEEPER_POS_QS}`);
    const out = {};
    for (const row of rows || []) {
      const s = row.stats || {};
      if (!getPlayer(row.player_id) || s.pts_ppr == null) continue;
      out[row.player_id] = { ppr: s.pts_ppr, half: s.pts_half_ppr ?? s.pts_ppr, std: s.pts_std ?? s.pts_ppr, opponent: row.opponent || null, team: normalizeTeam(row.team) };
    }
    return out;
  }, finished ? 6 * 60 * 60 * 1000 : 10 * 60 * 1000);
}

export async function getNflState() {
  return cached('state', () => fetchJson('https://api.sleeper.app/v1/state/nfl'));
}

// ---------- Sleeper ----------
const SLEEPER_POS_QS = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'].map((p) => `position[]=${p}`).join('&');

function sleeperPoints(stats = {}) {
  return { ppr: stats.pts_ppr ?? null, half: stats.pts_half_ppr ?? null, std: stats.pts_std ?? null };
}

async function fetchSleeper(season, week) {
  const [weekly, seasonal] = await Promise.all([
    fetchJson(`https://api.sleeper.app/projections/nfl/${season}/${week}?season_type=regular&${SLEEPER_POS_QS}`),
    fetchJson(`https://api.sleeper.app/projections/nfl/${season}?season_type=regular&${SLEEPER_POS_QS}`),
  ]);
  const out = {};
  for (const row of weekly) {
    if (!getPlayer(row.player_id)) continue;
    out[row.player_id] = { week: sleeperPoints(row.stats), opponent: row.opponent || null };
  }
  for (const row of seasonal) {
    if (!getPlayer(row.player_id)) continue;
    out[row.player_id] = { ...(out[row.player_id] || {}), season: sleeperPoints(row.stats) };
  }
  return out;
}

// ---------- ESPN ----------
// ESPN's default league (id 3) scores full PPR. Stat 53 is receptions, which lets us derive half/standard.
function espnPointsFrom(entry) {
  if (!entry) return null;
  const ppr = entry.appliedTotal ?? null;
  if (ppr == null) return null;
  const rec = entry.stats?.['53'] ?? 0;
  return { ppr, half: ppr - 0.5 * rec, std: ppr - rec };
}

async function fetchEspn(season, week) {
  const filter = {
    players: {
      filterSlotIds: { value: [0, 2, 4, 6, 16, 17] },
      filterActive: { value: true },
      filterStatsForTopScoringPeriodIds: { value: 2, additionalValue: [`11${season}${week}`, `10${season}`] },
      limit: 1500,
      sortPercOwned: { sortAsc: false, sortPriority: 1 },
    },
  };
  const data = await fetchJson(
    `${ESPN_BASE}/seasons/${season}/segments/0/leaguedefaults/3?scoringPeriodId=${week}&view=kona_player_info`,
    { headers: { 'X-Fantasy-Filter': JSON.stringify(filter) } },
  );
  const out = {};
  for (const entry of data.players || []) {
    const p = entry.player;
    const pos = ESPN_POSITIONS[p.defaultPositionId];
    if (!pos) continue;
    const id = matchPlayer({ name: p.fullName, pos, team: ESPN_TEAMS[p.proTeamId], espnId: p.id });
    if (!id) continue;
    const stats = p.stats || [];
    const weekEntry = stats.find((s) => s.statSourceId === 1 && s.statSplitTypeId === 1 && s.scoringPeriodId === Number(week));
    const seasonEntry = stats.find((s) => s.statSourceId === 1 && s.statSplitTypeId === 0 && String(s.seasonId) === String(season));
    out[id] = {
      week: espnPointsFrom(weekEntry),
      season: espnPointsFrom(seasonEntry),
      espnId: String(p.id),
      percentOwned: entry.player.ownership?.percentOwned ?? null,
    };
  }
  return out;
}

/**
 * Fetches (and caches) the public projection sources for a week.
 * Returns { players: { [sleeperId]: { sleeper, espn } }, sources: { sleeper: {ok, count, error}, espn: {...} } }
 */
export async function getProjections(season, week) {
  await loadPlayers();
  return cached(`proj:${season}:${week}`, async () => {
    const [sleeper, espn] = await Promise.allSettled([fetchSleeper(season, week), fetchEspn(season, week)]);
    const players = {};
    const sources = {};
    for (const [name, result] of [['sleeper', sleeper], ['espn', espn]]) {
      if (result.status === 'fulfilled') {
        sources[name] = { ok: true, count: Object.keys(result.value).length };
        for (const [id, v] of Object.entries(result.value)) {
          players[id] = players[id] || {};
          players[id][name] = v;
        }
      } else {
        sources[name] = { ok: false, count: 0, error: result.reason?.message || String(result.reason) };
        console.warn(`[projections] ${name} failed:`, sources[name].error);
      }
    }
    // Teams with a game this week, from Sleeper's opponent field. Anyone else is on bye.
    const teamsPlaying = [];
    if (sleeper.status === 'fulfilled') {
      for (const [id, v] of Object.entries(sleeper.value)) if (v.opponent && getPlayer(id)?.team) teamsPlaying.push(getPlayer(id).team);
    }
    return { players, sources, teamsPlaying: [...new Set(teamsPlaying)], season: String(season), week: Number(week), fetchedAt: new Date().toISOString() };
  });
}

/**
 * Blend every available source into one projection for a player.
 */
export function blendPlayer(id, proj, scoring = 'ppr') {
  const entry = proj.players[id] || {};
  const sources = {};
  const seasonSources = {};
  for (const name of Object.keys(SOURCE_WEIGHTS)) {
    const src = entry[name];
    const w = src?.week?.[scoring];
    const s = src?.season?.[scoring];
    if (typeof w === 'number' && Number.isFinite(w)) sources[name] = round1(w);
    if (typeof s === 'number' && Number.isFinite(s)) seasonSources[name] = round1(s);
  }
  const weighted = (obj) => {
    let total = 0;
    let weight = 0;
    for (const [name, v] of Object.entries(obj)) {
      total += v * SOURCE_WEIGHTS[name];
      weight += SOURCE_WEIGHTS[name];
    }
    return weight ? total / weight : null;
  };
  const vals = Object.values(sources);
  const blended = weighted(sources);
  const spread = vals.length > 1 ? Math.max(...vals) - Math.min(...vals) : 0;
  const seasonBlend = weighted(seasonSources);
  return {
    sources,
    projection: blended == null ? 0 : round1(blended),
    hasProjection: blended != null,
    spread: round1(spread),
    // Confidence drops as the sites disagree more (relative to the projection size).
    confidence: vals.length < 2 ? 'low' : spread <= Math.max(2, blended * 0.15) ? 'high' : spread <= Math.max(4, blended * 0.3) ? 'medium' : 'low',
    seasonProjection: seasonBlend == null ? null : round1(seasonBlend),
    opponent: entry.sleeper?.opponent || null,
    percentOwned: entry.espn?.percentOwned ?? null,
    bye: Boolean(proj.teamsPlaying?.length && getPlayer(id)?.team && !proj.teamsPlaying.includes(getPlayer(id).team)),
  };
}

export { normalizeTeam };
