// Fantasy Football Assistant — zero-dependency Node server.
// Serves the dashboard from /public and a small JSON API under /api.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './src/util.js';

// Load .env (Yahoo credentials) if present.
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
const yahoo = await import('./src/providers/yahoo.js');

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

const routes = [
  ['GET', /^\/api\/state$/, async () => {
    const s = await getNflState();
    return { season: s.season, week: Number(s.display_week || s.week), seasonType: s.season_type };
  }],
  ['GET', /^\/api\/players\/search$/, async ({ url }) => {
    await loadPlayers();
    return searchPlayers(url.searchParams.get('q') || '');
  }],
  ['GET', /^\/api\/teams$/, async () => (await teams.listTeams()).map(teams.publicTeam)],
  ['POST', /^\/api\/teams$/, async ({ body }) => {
    if (!body.name?.trim()) throw Object.assign(new Error('Team name is required'), { status: 400 });
    const { id, name, scoring, rosterSlots, benchSize, playerIds } = body;
    if (id) {
      const existing = await teams.getTeam(id);
      if (existing && existing.platform !== 'manual') {
        // Linked teams: only the scoring format can be overridden locally.
        return teams.publicTeam(await teams.upsertTeam({ id, scoring }));
      }
    }
    return teams.publicTeam(await teams.upsertTeam({ id, name: name.trim(), scoring, rosterSlots, benchSize, playerIds, platform: 'manual' }));
  }],
  ['DELETE', /^\/api\/teams\/([\w-]+)$/, async ({ params }) => {
    await teams.deleteTeam(params[0]);
    return { ok: true };
  }],
  ['POST', /^\/api\/teams\/([\w-]+)\/sync$/, async ({ params }) => teams.publicTeam(await teams.syncTeam(params[0]))],
  ['GET', /^\/api\/teams\/([\w-]+)\/dashboard$/, async ({ params, url }) => teams.buildDashboard(params[0], { week: url.searchParams.get('week') })],
  ['GET', /^\/api\/teams\/([\w-]+)\/trade-setup$/, async ({ params, url }) => teams.tradeSetup(params[0], { week: url.searchParams.get('week') })],
  ['POST', /^\/api\/teams\/([\w-]+)\/trade$/, async ({ params, body }) => teams.analyzeTeamTrade(params[0], {
    give: Array.isArray(body.give) ? body.give.map(String) : [],
    get: Array.isArray(body.get) ? body.get.map(String) : [],
    partnerId: body.partnerId || null,
    week: body.week,
  })],

  // Sleeper
  ['POST', /^\/api\/sleeper\/leagues$/, async ({ body }) => sleeper.listLeagues(body.username, body.season)],
  ['POST', /^\/api\/sleeper\/import$/, async ({ body }) => teams.publicTeam(await teams.importTeam('sleeper', { username: body.username, leagueId: body.leagueId }))],

  // ESPN
  ['POST', /^\/api\/espn\/teams$/, async ({ body }) => espn.listTeams(body)],
  ['POST', /^\/api\/espn\/import$/, async ({ body }) => teams.publicTeam(await teams.importTeam('espn', body))],

  // Yahoo
  ['GET', /^\/api\/yahoo\/status$/, async () => yahoo.status()],
  ['GET', /^\/api\/yahoo\/auth-url$/, async () => ({ url: yahoo.authUrl() })],
  ['POST', /^\/api\/yahoo\/token$/, async ({ body }) => {
    await yahoo.exchangeCode(body.code || '');
    return { ok: true };
  }],
  ['GET', /^\/api\/yahoo\/leagues$/, async () => yahoo.listLeagues()],
  ['GET', /^\/api\/yahoo\/teams$/, async ({ url }) => yahoo.listTeams(url.searchParams.get('leagueKey'))],
  ['POST', /^\/api\/yahoo\/import$/, async ({ body }) => teams.publicTeam(await teams.importTeam('yahoo', body))],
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
    const body = req.method === 'POST' ? await readBody(req) : {};
    const params = url.pathname.match(route[1]).slice(1);
    send(res, 200, await route[2]({ url, body, params }));
  } catch (err) {
    console.error(`[api] ${req.method} ${url.pathname}:`, err.message);
    send(res, err.status && err.status < 500 ? err.status : 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`Fantasy Football Assistant running at http://localhost:${PORT}`);
  loadPlayers().catch((err) => console.error('[players] failed to load:', err.message));
});
