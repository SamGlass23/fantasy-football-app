// Weekly position rankings: final results for past weeks, blended projections for the
// current and future weeks.
import { round1 } from './util.js';
import { loadPlayers, getPlayer } from './players.js';
import { getNflState, getProjections, getActuals, blendPlayer } from './projections.js';
import { getTeam } from './teams.js';

export const RANK_POSITIONS = { QB: ['QB'], RB: ['RB'], WR: ['WR'], TE: ['TE'], FLEX: ['RB', 'WR', 'TE'], K: ['K'], DEF: ['DEF'] };
const LIMITS = { QB: 40, RB: 60, WR: 60, TE: 40, FLEX: 100, K: 32, DEF: 32 };

/**
 * mode: 'past' (week is over: rank by points scored), 'current' (rank by projection, show
 * points already scored by early games), 'future' (rank by projection).
 */
export async function buildRankings({ week: weekParam, pos = 'QB', scoring, teamId, userId } = {}) {
  await loadPlayers();
  const positions = RANK_POSITIONS[pos];
  if (!positions) throw Object.assign(new Error(`Unknown position "${pos}"`), { status: 400 });

  const state = await getNflState();
  const season = state.season;
  const currentWeek = Number(state.display_week || state.week) || 1;
  const week = Math.min(18, Math.max(1, Number(weekParam) || currentWeek));
  const mode = week < currentWeek ? 'past' : week === currentWeek ? 'current' : 'future';

  const team = teamId && userId ? await getTeam(teamId, userId) : null;
  const fmt = ['ppr', 'half', 'std'].includes(scoring) ? scoring : team?.scoring || 'ppr';
  const mine = new Set(team?.playerIds || []);
  const rostered = new Set((team?.league?.teams || []).flatMap((t) => t.playerIds));

  const [proj, actuals] = await Promise.all([
    getProjections(season, week),
    mode === 'future' ? Promise.resolve(null) : getActuals(season, week, { finished: mode === 'past' }).catch(() => null),
  ]);

  const ids = new Set([...Object.keys(proj.players), ...Object.keys(actuals || {})]);
  let rows = [];
  for (const id of ids) {
    const base = getPlayer(id);
    if (!base || !positions.includes(base.pos)) continue;
    const b = blendPlayer(id, proj, fmt);
    const actual = actuals?.[id]?.[fmt] ?? null;
    rows.push({
      id,
      name: base.name,
      pos: base.pos,
      team: (mode === 'past' && actuals?.[id]?.team) || base.team, // the team they played for that week
      // Injury tags describe today, so they only make sense for this week and later.
      injury: mode === 'past' ? null : base.injury,
      opponent: actuals?.[id]?.opponent || b.opponent,
      bye: b.bye,
      projection: b.hasProjection ? b.projection : null,
      sources: b.sources,
      confidence: b.confidence,
      spread: b.spread,
      actual: actual == null ? null : round1(actual),
      ownership: mine.has(id) ? 'mine' : rostered.has(id) ? 'rostered' : rostered.size ? 'available' : null,
    });
  }

  // Projected rank (within this position group) is shown next to results in past weeks.
  const byProj = rows.filter((r) => r.projection > 0).sort((a, b) => b.projection - a.projection);
  byProj.forEach((r, i) => (r.projRank = i + 1));

  if (mode === 'past') {
    rows = rows.filter((r) => r.actual != null).sort((a, b) => b.actual - a.actual || (b.projection || 0) - (a.projection || 0));
    rows.forEach((r) => (r.diff = r.projection == null ? null : round1(r.actual - r.projection)));
  } else {
    rows = byProj;
  }
  rows.forEach((r, i) => (r.rank = i + 1));
  const top = rows.slice(0, LIMITS[pos]);

  // Headline cards.
  const summary = {};
  if (mode === 'past' && rows.length) {
    summary.topScorer = rows[0];
    const withProj = rows.filter((r) => r.diff != null);
    summary.boom = withProj.reduce((best, r) => (!best || r.diff > best.diff ? r : best), null);
    // A "bust" only counts for players people expected to start (top of the projections).
    const starters = withProj.filter((r) => r.projRank <= Math.max(12, Math.round(LIMITS[pos] / 3)));
    summary.bust = starters.reduce((worst, r) => (!worst || r.diff < worst.diff ? r : worst), null);
  } else if (rows.length) {
    summary.topProjected = rows[0];
  }
  if (mode !== 'past' && proj.teamsPlaying?.length) {
    const allTeams = new Set(Object.keys(proj.players).map((id) => getPlayer(id)?.team).filter(Boolean));
    summary.byeTeams = [...allTeams].filter((t) => !proj.teamsPlaying.includes(t)).sort();
  }
  const mineInList = top.filter((r) => r.ownership === 'mine');

  return {
    season,
    week,
    currentWeek,
    mode,
    pos,
    scoring: fmt,
    team: team ? { id: team.id, name: team.name, hasLeague: rostered.size > 0 } : null,
    sources: { ...proj.sources, actual: actuals ? { ok: true, count: Object.keys(actuals).length } : mode === 'future' ? null : { ok: false, count: 0 } },
    summary,
    myPlayersShown: mineInList.length,
    total: rows.length,
    rows: top,
  };
}
