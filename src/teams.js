// Saved teams (stored in the Supabase "teams" table) and the dashboard builder.
// Every function here takes the logged-in user ({ id, email, token }). Requests to Supabase
// carry the user's own token, so Row Level Security only ever returns that user's teams.
import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './util.js';
import { supabaseFetch } from './supabase.js';
import { loadPlayers, getPlayer, allPlayers } from './players.js';
import { getNflState, getProjections, blendPlayer } from './projections.js';
import * as sleeper from './providers/sleeper.js';
import * as espn from './providers/espn.js';
import {
  DEFAULT_SLOTS, DEFAULT_BENCH, SLOT_LABEL, optimalLineup, startSitAdvice, waiverRecommendations,
  tradeRecommendations, positionGrades, replacementLevels, tradeValue, isOut, analyzeTrade,
} from './recommend.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS = ['id', 'ownerId', 'name', 'platform', 'createdAt', 'updatedAt'];

/** Database row -> team object used by the rest of the app. */
export function fromRow(row) {
  return {
    ...(row.data || {}),
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    platform: row.platform,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Team object -> database columns (everything else goes in the jsonb "data" column). */
export function toRow(team) {
  const data = { ...team };
  for (const k of COLUMNS) delete data[k];
  return { name: team.name, platform: team.platform || 'manual', data, updated_at: new Date().toISOString() };
}

export async function listTeams(user) {
  const rows = await supabaseFetch('/rest/v1/teams?select=*&order=created_at.asc', { token: user.token });
  return rows.map(fromRow);
}

export async function getTeam(id, user) {
  if (!UUID.test(String(id))) return null;
  const rows = await supabaseFetch(`/rest/v1/teams?select=*&id=eq.${id}`, { token: user.token });
  return rows[0] ? fromRow(rows[0]) : null;
}

/** Public view of a team (never sends saved ESPN cookies back to the browser). */
export function publicTeam(t) {
  const { link, ownerId, ...rest } = t;
  return { ...rest, link: link ? { username: link.username, leagueId: link.leagueId, leagueKey: link.leagueKey } : null };
}

export async function upsertTeam(input, user) {
  if (!user?.token) throw new Error('upsertTeam needs a logged-in user');
  const existing = input.id ? await getTeam(input.id, user) : null;
  if (input.id && !existing) throw Object.assign(new Error('Team not found'), { status: 404 });
  const team = {
    ...(existing || {}),
    ...input,
    rosterSlots: input.rosterSlots || existing?.rosterSlots || DEFAULT_SLOTS,
    benchSize: input.benchSize ?? existing?.benchSize ?? DEFAULT_BENCH,
    scoring: input.scoring || existing?.scoring || 'ppr',
    playerIds: [...new Set(input.playerIds || existing?.playerIds || [])],
  };
  if (!team.name) throw Object.assign(new Error('Team name is required'), { status: 400 });
  const prefer = { Prefer: 'return=representation' };
  const rows = existing
    ? await supabaseFetch(`/rest/v1/teams?id=eq.${existing.id}`, { method: 'PATCH', token: user.token, body: toRow(team), headers: prefer })
    : await supabaseFetch('/rest/v1/teams', { method: 'POST', token: user.token, body: { ...toRow(team), owner_id: user.id }, headers: prefer });
  if (!rows?.[0]) throw Object.assign(new Error('Team not found'), { status: 404 });
  return fromRow(rows[0]);
}

export async function deleteTeam(id, user) {
  if (!UUID.test(String(id))) throw Object.assign(new Error('Team not found'), { status: 404 });
  const rows = await supabaseFetch(`/rest/v1/teams?id=eq.${id}`, { method: 'DELETE', token: user.token, headers: { Prefer: 'return=representation' } });
  if (!rows?.length) throw Object.assign(new Error('Team not found'), { status: 404 });
}

/**
 * Teams saved on this computer before the app used Supabase (data/teams.json) are copied into
 * the first account that logs in, then the file is renamed so they aren't copied twice.
 */
export async function importLocalTeams(user) {
  const file = path.join(DATA_DIR, 'teams.json');
  let local;
  try {
    local = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return 0;
  }
  // Rename first so two logins at the same moment can't both import.
  try {
    await fs.rename(file, path.join(DATA_DIR, `teams.imported-${Date.now()}.json`));
  } catch {
    return 0;
  }
  let count = 0;
  for (const t of Array.isArray(local) ? local : []) {
    const { id, ownerId, createdAt, updatedAt, ...rest } = t;
    if (!rest.name) continue;
    await upsertTeam(rest, user);
    count++;
  }
  return count;
}

async function importFrom(platform, link) {
  if (platform === 'sleeper') return sleeper.importLeague(link);
  if (platform === 'espn') return espn.importLeague(link);
  throw new Error(`Unknown platform ${platform}`);
}

export async function importTeam(platform, link, user) {
  const imported = await importFrom(platform, link);
  // Re-importing the same league team updates it instead of making a duplicate.
  const existing = (await listTeams(user)).find((t) => t.platform === platform && t.league?.id === imported.league.id && t.league?.myTeamId === imported.league.myTeamId);
  return upsertTeam({ ...imported, id: existing?.id, lastSynced: new Date().toISOString() }, user);
}

export async function syncTeam(id, user) {
  const team = await getTeam(id, user);
  if (!team) throw Object.assign(new Error('Team not found'), { status: 404 });
  if (team.platform === 'manual') return team;
  const imported = await importFrom(team.platform, team.link);
  return upsertTeam({ ...imported, id, lastSynced: new Date().toISOString() }, user);
}

function playerRow(id, players) {
  const p = players[id];
  if (!p) return null;
  return {
    id: p.id, name: p.name, pos: p.pos, team: p.team, injury: p.injury, opponent: p.opponent,
    projection: p.projection, sources: p.sources, spread: p.spread, confidence: p.confidence,
    seasonProjection: p.seasonProjection, tradeValue: Math.round(tradeValue(p) * 10) / 10, out: isOut(p),
    bye: p.bye, percentOwned: p.percentOwned,
  };
}

/**
 * Everything the dashboard and trade analyzer need for one team and week: blended projections
 * for every relevant player, the league's other teams, and replacement levels.
 */
async function buildContext(id, weekParam, user) {
  await loadPlayers();
  const team = await getTeam(id, user);
  if (!team) throw Object.assign(new Error('Team not found'), { status: 404 });

  const state = await getNflState();
  const season = state.season;
  const week = Number(weekParam) || Number(state.display_week || state.week) || 1;
  const proj = await getProjections(season, week);
  const sources = { ...proj.sources };

  const leagueTeams = team.league?.teams || [];
  const ids = new Set([...Object.keys(proj.players), ...team.playerIds, ...leagueTeams.flatMap((t) => t.playerIds)]);
  const players = {};
  for (const pid of ids) {
    const base = getPlayer(pid);
    if (base) players[pid] = { ...base, ...blendPlayer(pid, proj, team.scoring) };
  }

  const otherTeams = leagueTeams.filter((t) => t.id !== team.league?.myTeamId);
  const rostered = new Set(leagueTeams.flatMap((t) => t.playerIds).concat(team.playerIds));
  // Manual teams have no league to check, so treat players rostered in most ESPN leagues
  // (60%+ owned) as unavailable — otherwise every star would show up as a "waiver pickup".
  const MANUAL_OWNED_CUTOFF = 60;
  const available = Object.keys(players).filter((pid) =>
    !rostered.has(pid) && (otherTeams.length || (players[pid].percentOwned ?? 0) < MANUAL_OWNED_CUTOFF));
  const pool = Object.values(players).filter((p) => p.hasProjection);
  const levels = replacementLevels(pool, team.rosterSlots, leagueTeams.length || 12);
  return { team, season, week, proj, sources, players, leagueTeams, otherTeams, available, pool, levels };
}

export async function buildDashboard(id, { week: weekParam } = {}, user) {
  const { team, season, week, proj, sources, players, otherTeams, available, pool, levels } = await buildContext(id, weekParam, user);

  const { optimal, advice } = startSitAdvice(team, players);
  const waivers = waiverRecommendations(team, players, available);
  const trades = tradeRecommendations(team, players, { otherTeams: otherTeams.length ? otherTeams : null, market: pool, levels });
  const grades = positionGrades(team, players, { otherTeams: otherTeams.length ? otherTeams : null, allPlayers: pool });

  const currentStarters = team.starterIds?.length ? optimalLineup(team.starterIds, team.rosterSlots, players) : null;

  return {
    team: publicTeam(team),
    season,
    week,
    sources,
    fetchedAt: proj.fetchedAt,
    lineup: optimal.starters.map((s) => ({ slot: s.slot, slotLabel: SLOT_LABEL[s.slot] || s.slot, player: s.id ? playerRow(s.id, players) : null })),
    bench: optimal.bench.map((pid) => playerRow(pid, players)),
    projectedTotal: optimal.total,
    currentTotal: currentStarters ? currentStarters.total : null,
    advice,
    waivers: waivers.map((w) => ({ ...w, add: playerRow(w.addId, players), drop: w.dropId ? playerRow(w.dropId, players) : null })),
    trades: trades.map((t) => ({ ...t, giveRows: t.give.map((g) => playerRow(g, players)), getRows: t.get.map((g) => playerRow(g, players)) })),
    grades,
    unmatched: team.unmatched || [],
    mode: otherTeams.length ? 'league' : 'manual',
  };
}

/** Rosters for the trade analyzer: my players plus each league partner's players. */
export async function tradeSetup(id, { week } = {}, user) {
  const ctx = await buildContext(id, week, user);
  const rows = (ids) => ids.map((pid) => playerRow(pid, ctx.players)).filter(Boolean).sort((a, b) => b.tradeValue - a.tradeValue);
  return {
    team: publicTeam(ctx.team),
    week: ctx.week,
    myRoster: rows(ctx.team.playerIds),
    partners: ctx.otherTeams.map((t) => ({ id: t.id, name: t.name, players: rows(t.playerIds) })),
  };
}

/** Run a mock trade. give/get are Sleeper player ids; partnerId is a league team id (optional). */
export async function analyzeTeamTrade(id, { give = [], get = [], partnerId = null, week } = {}, user) {
  const ctx = await buildContext(id, week, user);
  const unknown = [...give, ...get].filter((pid) => !ctx.players[pid]);
  if (unknown.length) throw Object.assign(new Error('Some players could not be found. Try searching for them again.'), { status: 400 });
  const partner = partnerId ? ctx.otherTeams.find((t) => t.id === String(partnerId)) : null;
  if (partnerId && !partner) throw Object.assign(new Error('That trade partner is not in your league'), { status: 400 });

  const result = analyzeTrade(ctx.team, ctx.players, { give, get, partner, levels: ctx.levels });
  const row = (pid) => playerRow(pid, ctx.players);
  const mapLineup = (l) => l.starters.map((s) => ({ slot: s.slot, slotLabel: SLOT_LABEL[s.slot] || s.slot, player: s.id ? row(s.id) : null }));
  return {
    ...result,
    week: ctx.week,
    giveRows: give.map(row),
    getRows: get.map(row),
    lineupBefore: mapLineup(result.lineupBefore),
    lineupAfter: mapLineup(result.lineupAfter),
    entering: result.entering.map(row),
    leaving: result.leaving.map(row),
    suggestedDrops: result.suggestedDrops.map(row),
    partner: partner && result.valid ? { id: partner.id, name: partner.name, ...result.partner } : null,
  };
}

export { allPlayers };
