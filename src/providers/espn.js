// ESPN leagues: public leagues need only the league ID. Private leagues also need the
// espn_s2 and SWID cookies from a logged-in browser session on espn.com.
import { fetchJson } from '../util.js';
import { loadPlayers, matchPlayer } from '../players.js';
import { ESPN_POSITIONS, ESPN_TEAMS } from '../projections.js';

const API = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl';
const SLOT_MAP = { 0: 'QB', 2: 'RB', 4: 'WR', 6: 'TE', 16: 'DEF', 17: 'K', 23: 'FLEX', 7: 'SUPER_FLEX', 3: 'WRRB_FLEX', 5: 'REC_FLEX' };
const BENCH_SLOT = 20;

function headersFor({ espnS2, swid }) {
  if (!espnS2 || !swid) return {};
  const s = swid.trim().startsWith('{') ? swid.trim() : `{${swid.trim()}}`;
  return { Cookie: `espn_s2=${espnS2.trim()}; SWID=${s}` };
}

async function fetchLeague({ leagueId, season, espnS2, swid }) {
  const url = `${API}/seasons/${season}/segments/0/leagues/${encodeURIComponent(leagueId)}?view=mTeam&view=mRoster&view=mSettings`;
  try {
    return await fetchJson(url, { headers: headersFor({ espnS2, swid }) });
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      throw new Error('ESPN says this league is private. Add your espn_s2 and SWID cookies using the steps below, then try again.');
    }
    if (err.status === 404) throw new Error(`ESPN league ${leagueId} was not found for ${season}.`);
    throw err;
  }
}

function teamName(t) {
  return t.name || `${t.location || ''} ${t.nickname || ''}`.trim() || t.abbrev || `Team ${t.id}`;
}

export async function listTeams(opts) {
  const data = await fetchLeague(opts);
  return {
    leagueName: data.settings?.name || `ESPN League ${opts.leagueId}`,
    teams: (data.teams || []).map((t) => ({ id: String(t.id), name: teamName(t), abbrev: t.abbrev })),
  };
}

function scoringFormat(settings) {
  const items = settings?.scoringSettings?.scoringItems || [];
  const rec = items.find((i) => i.statId === 53)?.points ?? 0;
  return rec >= 0.75 ? 'ppr' : rec >= 0.25 ? 'half' : 'std';
}

export async function importLeague({ leagueId, season, teamId, espnS2, swid }) {
  await loadPlayers();
  const data = await fetchLeague({ leagueId, season, espnS2, swid });
  const counts = data.settings?.rosterSettings?.lineupSlotCounts || {};
  const rosterSlots = {};
  let benchSize = 0;
  for (const [slotId, count] of Object.entries(counts)) {
    if (!count) continue;
    if (Number(slotId) === BENCH_SLOT) benchSize = count;
    else if (SLOT_MAP[slotId]) rosterSlots[SLOT_MAP[slotId]] = (rosterSlots[SLOT_MAP[slotId]] || 0) + count;
  }

  const unmatched = [];
  const teams = (data.teams || []).map((t) => {
    const playerIds = [];
    const starterIds = [];
    for (const e of t.roster?.entries || []) {
      const p = e.playerPoolEntry?.player;
      if (!p) continue;
      const pos = ESPN_POSITIONS[p.defaultPositionId];
      if (!pos) continue;
      const id = matchPlayer({ name: p.fullName, pos, team: ESPN_TEAMS[p.proTeamId], espnId: p.id });
      if (id) {
        playerIds.push(id);
        if (![BENCH_SLOT, 21].includes(e.lineupSlotId)) starterIds.push(id);
      } else if (String(t.id) === String(teamId)) unmatched.push(p.fullName);
    }
    return { id: String(t.id), name: teamName(t), playerIds, starterIds };
  });
  const myTeam = teams.find((t) => t.id === String(teamId));
  if (!myTeam) throw new Error('That team is not in this league');

  return {
    name: myTeam.name,
    platform: 'espn',
    scoring: scoringFormat(data.settings),
    rosterSlots,
    benchSize,
    playerIds: myTeam.playerIds,
    starterIds: myTeam.starterIds,
    unmatched,
    league: { id: String(leagueId), name: data.settings?.name || `ESPN League ${leagueId}`, season: String(season), myTeamId: myTeam.id, teams },
    link: { leagueId: String(leagueId), season: String(season), teamId: String(teamId), espnS2: espnS2 || '', swid: swid || '' },
  };
}
