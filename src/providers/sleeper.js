// Sleeper's API is public: a username is all we need to find a user's leagues and roster.
import { fetchJson } from '../util.js';
import { getPlayer, loadPlayers } from '../players.js';

const API = 'https://api.sleeper.app/v1';
const SLOT_MAP = {
  QB: 'QB', RB: 'RB', WR: 'WR', TE: 'TE', K: 'K', DEF: 'DEF',
  FLEX: 'FLEX', SUPER_FLEX: 'SUPER_FLEX', REC_FLEX: 'REC_FLEX', WRRB_FLEX: 'WRRB_FLEX',
};

async function getUser(username) {
  const user = await fetchJson(`${API}/user/${encodeURIComponent(username.trim())}`);
  if (!user) throw new Error(`Sleeper user "${username}" not found`);
  return user;
}

export async function listLeagues(username, season) {
  const user = await getUser(username);
  const leagues = (await fetchJson(`${API}/user/${user.user_id}/leagues/nfl/${season}`)) || [];
  return {
    userId: user.user_id,
    displayName: user.display_name,
    leagues: leagues.map((l) => ({ id: l.league_id, name: l.name, size: l.total_rosters, season: l.season, status: l.status })),
  };
}

function scoringFormat(settings = {}) {
  const rec = settings.rec ?? 0;
  return rec >= 0.75 ? 'ppr' : rec >= 0.25 ? 'half' : 'std';
}

export async function importLeague({ username, leagueId }) {
  await loadPlayers();
  const user = await getUser(username);
  const [league, rosters, users] = await Promise.all([
    fetchJson(`${API}/league/${leagueId}`),
    fetchJson(`${API}/league/${leagueId}/rosters`),
    fetchJson(`${API}/league/${leagueId}/users`),
  ]);
  if (!league) throw new Error('League not found');

  const rosterSlots = {};
  let benchSize = 0;
  for (const slot of league.roster_positions || []) {
    if (slot === 'BN') benchSize++;
    else if (SLOT_MAP[slot]) rosterSlots[SLOT_MAP[slot]] = (rosterSlots[SLOT_MAP[slot]] || 0) + 1;
  }

  const userNames = Object.fromEntries((users || []).map((u) => [u.user_id, u.metadata?.team_name || u.display_name]));
  const teams = (rosters || []).map((r) => ({
    id: String(r.roster_id),
    ownerId: r.owner_id,
    name: userNames[r.owner_id] || `Team ${r.roster_id}`,
    playerIds: (r.players || []).filter((id) => getPlayer(id)),
  }));
  const mine = (rosters || []).find((r) => r.owner_id === user.user_id || (r.co_owners || []).includes(user.user_id));
  if (!mine) throw new Error(`${username} does not own a roster in this league`);
  const myTeam = teams.find((t) => t.id === String(mine.roster_id));

  return {
    name: myTeam.name,
    platform: 'sleeper',
    scoring: scoringFormat(league.scoring_settings),
    rosterSlots,
    benchSize,
    playerIds: myTeam.playerIds,
    starterIds: (mine.starters || []).filter((id) => getPlayer(id)),
    unmatched: [],
    league: { id: league.league_id, name: league.name, season: league.season, myTeamId: myTeam.id, teams },
    link: { username, leagueId },
  };
}
