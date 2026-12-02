// Saved teams (stored in data/teams.json) and the dashboard builder.
import crypto from 'node:crypto';
import { readJsonFile, writeJsonFile } from './util.js';
import { loadPlayers, getPlayer, allPlayers } from './players.js';
import { getNflState, getProjections, blendPlayer } from './projections.js';
import * as sleeper from './providers/sleeper.js';
import * as espn from './providers/espn.js';
import * as yahoo from './providers/yahoo.js';
import {
  DEFAULT_SLOTS, DEFAULT_BENCH, SLOT_LABEL, optimalLineup, startSitAdvice, waiverRecommendations,
  tradeRecommendations, positionGrades, replacementLevels, tradeValue, isOut,
} from './recommend.js';

const FILE = 'teams.json';

export async function listTeams() {
  return readJsonFile(FILE, []);
}

async function saveAll(teams) {
  await writeJsonFile(FILE, teams);
}

export async function getTeam(id) {
  return (await listTeams()).find((t) => t.id === id) || null;
}

/** Public view of a team (never sends saved ESPN cookies back to the browser). */
export function publicTeam(t) {
  const { link, ...rest } = t;
  return { ...rest, link: link ? { username: link.username, leagueId: link.leagueId, leagueKey: link.leagueKey } : null };
}

export async function upsertTeam(input) {
  const teams = await listTeams();
  const now = new Date().toISOString();
  const existing = input.id ? teams.find((t) => t.id === input.id) : null;
  const team = {
    ...(existing || {}),
    ...input,
    id: existing?.id || crypto.randomUUID(),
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

export async function deleteTeam(id) {
  const teams = await listTeams();
  await saveAll(teams.filter((t) => t.id !== id));
}

async function importFrom(platform, link) {
  if (platform === 'sleeper') return sleeper.importLeague(link);
  if (platform === 'espn') return espn.importLeague(link);
  if (platform === 'yahoo') return yahoo.importLeague(link);
  throw new Error(`Unknown platform ${platform}`);
}

export async function importTeam(platform, link) {
  const imported = await importFrom(platform, link);
  // Re-importing the same league team updates it instead of making a duplicate.
  const existing = (await listTeams()).find((t) => t.platform === platform && t.league?.id === imported.league.id && t.league?.myTeamId === imported.league.myTeamId);
  return upsertTeam({ ...imported, id: existing?.id, lastSynced: new Date().toISOString() });
}

export async function syncTeam(id) {
  const team = await getTeam(id);
  if (!team) throw new Error('Team not found');
  if (team.platform === 'manual') return team;
  const imported = await importFrom(team.platform, team.link);
  return upsertTeam({ ...imported, id, lastSynced: new Date().toISOString() });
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

export async function buildDashboard(id, { week: weekParam } = {}) {
  await loadPlayers();
  const team = await getTeam(id);
  if (!team) throw new Error('Team not found');

  const state = await getNflState();
  const season = state.season;
  const week = Number(weekParam) || Number(state.display_week || state.week) || 1;
  const proj = await getProjections(season, week);
  const sources = { ...proj.sources };

  // Yahoo projections exist only inside a linked Yahoo league.
  const extra = {};
  if (team.platform === 'yahoo') {
    try {
      extra.yahoo = await yahoo.fetchProjections(team, week);
      sources.yahoo = { ok: true, count: Object.keys(extra.yahoo).length, experimental: true };
    } catch (err) {
      sources.yahoo = { ok: false, count: 0, error: `Yahoo projections unavailable: ${err.message}`, experimental: true };
    }
  } else {
    sources.yahoo = { ok: false, count: 0, error: 'Yahoo projections need a linked Yahoo league (Yahoo has no public projection feed).' };
  }

  const leagueTeams = team.league?.teams || [];
  const ids = new Set([...Object.keys(proj.players), ...team.playerIds, ...leagueTeams.flatMap((t) => t.playerIds)]);
  const players = {};
  for (const pid of ids) {
    const base = getPlayer(pid);
    if (base) players[pid] = { ...base, ...blendPlayer(pid, proj, team.scoring, extra) };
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

export { allPlayers };
