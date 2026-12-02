// Yahoo Fantasy requires OAuth 2.0. You register a free app at https://developer.yahoo.com/apps/
// and put its Client ID/Secret in a .env file (see README). We use Yahoo's "oob" flow: the user
// approves access on Yahoo, copies the code Yahoo shows, and pastes it into the app.
import { fetchJson, readJsonFile, writeJsonFile } from '../util.js';
import { loadPlayers, matchPlayer } from '../players.js';

const AUTH = 'https://api.login.yahoo.com/oauth2';
const API = 'https://fantasysports.yahooapis.com/fantasy/v2';
const TOKEN_FILE = 'yahoo-token.json';
const SLOT_MAP = { QB: 'QB', RB: 'RB', WR: 'WR', TE: 'TE', K: 'K', DEF: 'DEF', 'W/R/T': 'FLEX', 'Q/W/R/T': 'SUPER_FLEX', 'W/T': 'REC_FLEX', 'W/R': 'WRRB_FLEX' };

const clientId = () => process.env.YAHOO_CLIENT_ID;
const clientSecret = () => process.env.YAHOO_CLIENT_SECRET;

export function isConfigured() {
  return Boolean(clientId() && clientSecret());
}

export async function status() {
  const token = await readJsonFile(TOKEN_FILE, null);
  return { configured: isConfigured(), authorized: Boolean(token?.refresh_token) };
}

export function authUrl() {
  if (!isConfigured()) throw new Error('Yahoo is not configured. Add YAHOO_CLIENT_ID and YAHOO_CLIENT_SECRET to .env');
  const qs = new URLSearchParams({ client_id: clientId(), redirect_uri: 'oob', response_type: 'code', language: 'en-us' });
  return `${AUTH}/request_auth?${qs}`;
}

async function tokenRequest(params) {
  const basic = Buffer.from(`${clientId()}:${clientSecret()}`).toString('base64');
  const res = await fetch(`${AUTH}/get_token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ redirect_uri: 'oob', ...params }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Yahoo token error: ${body.error_description || body.error || res.status}`);
  const token = { ...body, expires_at: Date.now() + (body.expires_in - 60) * 1000 };
  await writeJsonFile(TOKEN_FILE, token);
  return token;
}

export async function exchangeCode(code) {
  if (!isConfigured()) throw new Error('Yahoo is not configured');
  await tokenRequest({ grant_type: 'authorization_code', code: code.trim() });
}

async function accessToken() {
  let token = await readJsonFile(TOKEN_FILE, null);
  if (!token?.refresh_token) throw new Error('Yahoo is not linked yet. Click "Authorize Yahoo" first.');
  if (Date.now() > token.expires_at) token = await tokenRequest({ grant_type: 'refresh_token', refresh_token: token.refresh_token });
  return token.access_token;
}

async function yget(path) {
  const sep = path.includes('?') ? '&' : '?';
  const data = await fetchJson(`${API}${path}${sep}format=json`, { headers: { Authorization: `Bearer ${await accessToken()}` } });
  return data.fantasy_content;
}

// Yahoo's JSON wraps lists as {"0": {...}, "1": {...}, "count": 2} and objects as arrays of
// single-key objects. These two helpers flatten that.
function list(obj, key) {
  if (!obj) return [];
  return Object.keys(obj).filter((k) => k !== 'count').map((k) => obj[k][key]);
}
function meta(arr) {
  const out = {};
  for (const part of Array.isArray(arr) ? arr : [arr]) {
    if (Array.isArray(part)) Object.assign(out, meta(part));
    else if (part && typeof part === 'object') Object.assign(out, part);
  }
  return out;
}

export async function listLeagues() {
  const fc = await yget('/users;use_login=1/games;game_keys=nfl/leagues');
  const user = fc.users['0'].user;
  const games = list(user[1].games, 'game');
  const leagues = [];
  for (const g of games) {
    const gm = meta(g[0]);
    for (const l of list(g[1]?.leagues, 'league')) {
      const lm = meta(l);
      leagues.push({ key: lm.league_key, name: lm.name, season: gm.season || lm.season, size: lm.num_teams });
    }
  }
  return leagues.sort((a, b) => String(b.season).localeCompare(String(a.season)));
}

export async function listTeams(leagueKey) {
  const fc = await yget(`/league/${leagueKey}/teams`);
  return list(fc.league[1].teams, 'team').map((t) => {
    const m = meta(t[0]);
    return { key: m.team_key, name: m.name, mine: Number(m.is_owned_by_current_login) === 1 };
  });
}

function yahooPlayerToId(p) {
  const pos = (p.display_position || p.primary_position || '').split(',')[0];
  return matchPlayer({ name: p.name?.full, pos: pos === 'DEF' ? 'DEF' : pos, team: p.editorial_team_abbr, yahooId: p.player_id });
}

export async function importLeague({ leagueKey, teamKey }) {
  await loadPlayers();
  const [settingsFc, rostersFc] = await Promise.all([yget(`/league/${leagueKey}/settings`), yget(`/league/${leagueKey}/teams/roster`)]);
  const lmeta = meta(settingsFc.league[0]);
  const settings = settingsFc.league[1].settings[0];

  const rosterSlots = {};
  let benchSize = 0;
  for (const rp of settings.roster_positions || []) {
    const { position, count } = rp.roster_position;
    if (position === 'BN') benchSize = Number(count);
    else if (SLOT_MAP[position]) rosterSlots[SLOT_MAP[position]] = (rosterSlots[SLOT_MAP[position]] || 0) + Number(count);
  }
  const recMod = (settings.stat_modifiers?.stats || []).find((s) => String(s.stat.stat_id) === '11');
  const rec = Number(recMod?.stat.value || 0);
  const scoring = rec >= 0.75 ? 'ppr' : rec >= 0.25 ? 'half' : 'std';

  const unmatched = [];
  const playerKeys = {}; // sleeperId -> yahoo player_key (used for the Yahoo projection lookup)
  const teams = list(rostersFc.league[1].teams, 'team').map((t) => {
    const tm = meta(t[0]);
    const roster = t[1]?.roster?.['0']?.players;
    const playerIds = [];
    const starterIds = [];
    for (const pl of list(roster, 'player')) {
      const pm = meta(pl[0]);
      const id = yahooPlayerToId(pm);
      if (id) {
        playerIds.push(id);
        playerKeys[id] = pm.player_key;
        const sel = meta(pl[1]?.selected_position || []).position;
        if (sel && !['BN', 'IR'].includes(sel)) starterIds.push(id);
      } else if (tm.team_key === teamKey) unmatched.push(pm.name?.full);
    }
    return { id: tm.team_key, name: tm.name, playerIds, starterIds };
  });
  const myTeam = teams.find((t) => t.id === teamKey);
  if (!myTeam) throw new Error('That team is not in this league');

  return {
    name: myTeam.name,
    platform: 'yahoo',
    scoring,
    rosterSlots,
    benchSize,
    playerIds: myTeam.playerIds,
    starterIds: myTeam.starterIds,
    unmatched,
    league: { id: leagueKey, name: lmeta.name, season: String(lmeta.season), myTeamId: teamKey, teams },
    link: { leagueKey, teamKey, playerKeys },
  };
}

/**
 * EXPERIMENTAL: Yahoo does not document a projections endpoint in its public API. This asks for
 * "projected_week" stats for the league's rostered players; if Yahoo rejects it, the Yahoo column
 * stays empty and the blend uses the other sources. Points come back in the league's own scoring.
 */
export async function fetchProjections(team, week) {
  const keys = team.link?.playerKeys || {};
  const entries = Object.entries(keys);
  const out = {};
  for (let i = 0; i < entries.length; i += 25) {
    const chunk = entries.slice(i, i + 25);
    const fc = await yget(`/league/${team.link.leagueKey}/players;player_keys=${chunk.map(([, k]) => k).join(',')}/stats;type=projected_week;week=${week}`);
    const byKey = Object.fromEntries(chunk.map(([id, k]) => [k, id]));
    for (const pl of list(fc.league[1].players, 'player')) {
      const pm = meta(pl[0]);
      const total = Number(pl[1]?.player_points?.total);
      const id = byKey[pm.player_key];
      if (id && Number.isFinite(total)) out[id] = { week: { ppr: total, half: total, std: total } };
    }
  }
  return out;
}
