// Saved teams (stored in data/teams.json) and the dashboard builder.
// Every team belongs to one account (ownerId). Every function here takes the logged-in user's id
// and only ever sees that user's teams.
import crypto from 'node:crypto';
import { readJsonFile, writeJsonFile } from './util.js';
import { loadPlayers, getPlayer, allPlayers } from './players.js';
import { getNflState, getProjections, blendPlayer } from './projections.js';
import * as sleeper from './providers/sleeper.js';
import * as espn from './providers/espn.js';
import {
  DEFAULT_SLOTS, DEFAULT_BENCH, SLOT_LABEL, optimalLineup, startSitAdvice, waiverRecommendations,
  tradeRecommendations, positionGrades, replacementLevels, tradeValue, isOut, analyzeTrade,
} from './recommend.js';

const FILE = 'teams.json';

async function allTeams() {
  return readJsonFile(FILE, []);
}

async function saveAll(teams) {
  await writeJsonFile(FILE, teams);
}

export async function listTeams(userId) {
  return (await allTeams()).filter((t) => t.ownerId === userId);
}

export async function getTeam(id, userId) {
  return (await allTeams()).find((t) => t.id === id && t.ownerId === userId) || null;
}

/** Teams saved before accounts existed have no owner; the first account to sign up gets them. */
export async function claimUnownedTeams(userId) {
  const teams = await allTeams();
  let claimed = 0;
  for (const t of teams) {
    if (t.ownerId) continue;
    t.ownerId = userId;
    claimed++;
  }
  if (claimed) await saveAll(teams);
  return claimed;
}

/** Public view of a team (never sends saved ESPN cookies back to the browser). */
export function publicTeam(t) {
  const { link, ...rest } = t;
  return { ...rest, link: link ? { username: link.username, leagueId: link.leagueId, leagueKey: link.leagueKey } : null };
}

export async function upsertTeam(input, userId) {
  if (!userId) throw new Error('upsertTeam needs a user');
  const teams = await allTeams();
  const now = new Date().toISOString();
  const existing = input.id ? teams.find((t) => t.id === input.id && t.ownerId === userId) : null;
  if (input.id && !existing) throw Object.assign(new Error('Team not found'), { status: 404 });
  const team = {
    ...(existing || {}),
    ...input,
    id: existing?.id || crypto.randomUUID(),
    ownerId: userId,
    rosterSlots: input.rosterSlots || existing?.rosterSlots || DEFAULT_SLOTS,
    benchSize: input.benchSize ?? existing?.benchSize ?? DEFAULT_BENCH,
    scoring: input.scoring || existing?.scoring || 'ppr',
    playerIds: [...new Set(input.playerIds || existing?.playerIds || [])],
    updatedAt: now,
    createdAt: existing?.createdAt || now,
  };
  if (existing) teams[teams.indexOf(existing)] = team;
  else teams.push(team);
  await saveAll(teams);
  return team;
}

export async function deleteTeam(id, userId) {
  const teams = await allTeams();
  const kept = teams.filter((t) => !(t.id === id && t.ownerId === userId));
  if (kept.length === teams.length) throw Object.assign(new Error('Team not found'), { status: 404 });
  await saveAll(kept);
}

async function importFrom(platform, link) {
  if (platform === 'sleeper') return sleeper.importLeague(link);
  if (platform === 'espn') return espn.importLeague(link);
  throw new Error(`Unknown platform ${platform}`);
}

export async function importTeam(platform, link, userId) {
  const imported = await importFrom(platform, link);
  // Re-importing the same league team updates it instead of making a duplicate.
  const existing = (await listTeams(userId)).find((t) => t.platform === platform && t.league?.id === imported.league.id && t.league?.myTeamId === imported.league.myTeamId);
  return upsertTeam({ ...imported, id: existing?.id, lastSynced: new Date().toISOString() }, userId);
}

export async function syncTeam(id, userId) {
  const team = await getTeam(id, userId);
  if (!team) throw Object.assign(new Error('Team not found'), { status: 404 });
  if (team.platform === 'manual') return team;
  const imported = await importFrom(team.platform, team.link);
  return upsertTeam({ ...imported, id, lastSynced: new Date().toISOString() }, userId);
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
async function buildContext(id, weekParam, userId) {
  await loadPlayers();
  const team = await getTeam(id, userId);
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

export async function buildDashboard(id, { week: weekParam } = {}, userId) {
  const { team, season, week, proj, sources, players, otherTeams, available, pool, levels } = await buildContext(id, weekParam, userId);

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
export async function tradeSetup(id, { week } = {}, userId) {
  const ctx = await buildContext(id, week, userId);
  const rows = (ids) => ids.map((pid) => playerRow(pid, ctx.players)).filter(Boolean).sort((a, b) => b.tradeValue - a.tradeValue);
  return {
    team: publicTeam(ctx.team),
    week: ctx.week,
    myRoster: rows(ctx.team.playerIds),
    partners: ctx.otherTeams.map((t) => ({ id: t.id, name: t.name, players: rows(t.playerIds) })),
  };
}

/** Run a mock trade. give/get are Sleeper player ids; partnerId is a league team id (optional). */
export async function analyzeTeamTrade(id, { give = [], get = [], partnerId = null, week } = {}, userId) {
  const ctx = await buildContext(id, week, userId);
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
