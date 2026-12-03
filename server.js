// Fantasy Football Assistant — zero-dependency Node server.
// Serves the dashboard from /public and a small JSON API under /api.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './src/util.js';

// Load .env (e.g. PORT=3001) if present.
try {
  process.loadEnvFile?.(path.join(ROOT, '.env'));
} catch {
  /* no .env file — fine */
}

const { loadPlayers, searchPlayers } = await import('./src/players.js');
const { getNflState } = await import('./src/projections.js');
const teams = await import('./src/teams.js');
const sleeper = await import('./src/providers/sleeper.js');
const espn = await import('./src/providers/espn.js');
const { buildRankings } = await import('./src/rankings.js');
const auth = await import('./src/auth.js');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(ROOT, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 1e6) throw new Error('Body too large');
  }
  return data ? JSON.parse(data) : {};
}

// Routes marked PUBLIC work without logging in; every other route needs a session and gets `user`.
const PUBLIC_ROUTE = true;
const routes = [
  ['GET', /^\/api\/state$/, async () => {
    const s = await getNflState();
    return { season: s.season, week: Number(s.display_week || s.week), seasonType: s.season_type };
  }, PUBLIC_ROUTE],

  // Accounts
  ['GET', /^\/api\/auth\/me$/, async ({ req }) => ({ user: await auth.userFromRequest(req) }), PUBLIC_ROUTE],
  ['POST', /^\/api\/auth\/signup$/, async ({ body, setCookie }) => {
    const { user, isFirstUser } = await auth.createUser(body.username, body.password);
    // Teams saved before accounts existed go to the first account, so nobody loses their team.
    const claimed = isFirstUser ? await teams.claimUnownedTeams(user.id) : 0;
    setCookie(auth.sessionCookie(await auth.createSession(user.id)));
    return { user, claimedTeams: claimed };
  }, PUBLIC_ROUTE],
  ['POST', /^\/api\/auth\/login$/, async ({ body, setCookie }) => {
    const user = await auth.authenticate(body.username, body.password);
    setCookie(auth.sessionCookie(await auth.createSession(user.id)));
    return { user };
  }, PUBLIC_ROUTE],
  ['POST', /^\/api\/auth\/logout$/, async ({ req, setCookie }) => {
    await auth.destroySession(req);
    setCookie(auth.sessionCookie('', { clear: true }));
    return { ok: true };
  }, PUBLIC_ROUTE],

  ['GET', /^\/api\/players\/search$/, async ({ url }) => {
    await loadPlayers();
    return searchPlayers(url.searchParams.get('q') || '');
  }],
  ['GET', /^\/api\/rankings$/, async ({ url, user }) => buildRankings({
    week: url.searchParams.get('week'),
    pos: (url.searchParams.get('pos') || 'QB').toUpperCase(),
    scoring: url.searchParams.get('scoring'),
    teamId: url.searchParams.get('teamId'),
    userId: user.id,
  })],
  ['GET', /^\/api\/teams$/, async ({ user }) => (await teams.listTeams(user.id)).map(teams.publicTeam)],
  ['POST', /^\/api\/teams$/, async ({ body, user }) => {
    if (!body.name?.trim()) throw Object.assign(new Error('Team name is required'), { status: 400 });
    const { id, name, scoring, rosterSlots, benchSize, playerIds } = body;
    if (id) {
      const existing = await teams.getTeam(id, user.id);
      if (existing && existing.platform !== 'manual') {
        // Linked teams: only the scoring format can be overridden locally.
        return teams.publicTeam(await teams.upsertTeam({ id, scoring }, user.id));
      }
    }
    return teams.publicTeam(await teams.upsertTeam({ id, name: name.trim(), scoring, rosterSlots, benchSize, playerIds, platform: 'manual' }, user.id));
  }],
  ['DELETE', /^\/api\/teams\/([\w-]+)$/, async ({ params, user }) => {
    await teams.deleteTeam(params[0], user.id);
    return { ok: true };
  }],
  ['POST', /^\/api\/teams\/([\w-]+)\/sync$/, async ({ params, user }) => teams.publicTeam(await teams.syncTeam(params[0], user.id))],
  ['GET', /^\/api\/teams\/([\w-]+)\/dashboard$/, async ({ params, url, user }) => teams.buildDashboard(params[0], { week: url.searchParams.get('week') }, user.id)],
  ['GET', /^\/api\/teams\/([\w-]+)\/trade-setup$/, async ({ params, url, user }) => teams.tradeSetup(params[0], { week: url.searchParams.get('week') }, user.id)],
  ['POST', /^\/api\/teams\/([\w-]+)\/trade$/, async ({ params, body, user }) => teams.analyzeTeamTrade(params[0], {
    give: Array.isArray(body.give) ? body.give.map(String) : [],
    get: Array.isArray(body.get) ? body.get.map(String) : [],
    partnerId: body.partnerId || null,
    week: body.week,
  }, user.id)],

  // Sleeper
  ['POST', /^\/api\/sleeper\/leagues$/, async ({ body }) => sleeper.listLeagues(body.username, body.season)],
  ['POST', /^\/api\/sleeper\/import$/, async ({ body, user }) => teams.publicTeam(await teams.importTeam('sleeper', { username: body.username, leagueId: body.leagueId }, user.id))],

  // ESPN
  ['POST', /^\/api\/espn\/teams$/, async ({ body }) => espn.listTeams(body)],
  ['POST', /^\/api\/espn\/import$/, async ({ body, user }) => teams.publicTeam(await teams.importTeam('espn', body, user.id))],
];

async function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'Forbidden' });
  try {
    const content = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(content);
  } catch {
    const index = await fs.readFile(path.join(PUBLIC, 'index.html'));
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    res.end(index);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (!url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname);
  const route = routes.find(([method, re]) => method === req.method && re.test(url.pathname));
  if (!route) return send(res, 404, { error: 'Not found' });
  try {
    // Only accept JSON for writes: a plain HTML form on another site can't send this content type.
    if (req.method === 'POST' && !String(req.headers['content-type'] || '').startsWith('application/json')) {
      return send(res, 415, { error: 'Requests must be JSON' });
    }
    const user = route[3] === PUBLIC_ROUTE ? null : await auth.userFromRequest(req);
    if (route[3] !== PUBLIC_ROUTE && !user) return send(res, 401, { error: 'Please log in.' });
    const body = req.method === 'POST' ? await readBody(req) : {};
    const params = url.pathname.match(route[1]).slice(1);
    const setCookie = (c) => res.setHeader('Set-Cookie', c);
    send(res, 200, await route[2]({ url, body, params, user, req, setCookie }));
  } catch (err) {
    console.error(`[api] ${req.method} ${url.pathname}:`, err.message);
    send(res, err.status && err.status < 500 ? err.status : 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`Fantasy Football Assistant running at http://localhost:${PORT}`);
  loadPlayers().catch((err) => console.error('[players] failed to load:', err.message));
});
