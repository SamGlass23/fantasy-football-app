// The app's request handler: the JSON API under /api, plus the files in /public.
// server.js runs it locally and exports it for Vercel.
import fs from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './util.js';

import { loadPlayers, searchPlayers } from './players.js';
import { getNflState } from './projections.js';
import * as teams from './teams.js';
import * as sleeper from './providers/sleeper.js';
import * as espn from './providers/espn.js';
import { buildRankings } from './rankings.js';
import * as auth from './auth.js';
import { supabaseConfig, notConfiguredError } from './supabase.js';

const PUBLIC = path.join(ROOT, 'public');
// Written as a literal URL so Vercel's bundler sees it and ships index.html with the server
// (Vercel serves the rest of public/ from its CDN, but not at "/").
const INDEX_HTML = new URL('../public/index.html', import.meta.url);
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

const publicUser = (u) => ({ id: u.id, email: u.email });

/** Log the user in (cookies) and move any teams saved on this computer into their account. */
async function startSession(user, session, { setCookie, cookieOpts }) {
  setCookie(auth.sessionCookies(session, cookieOpts));
  const importedTeams = await teams.importLocalTeams(user).catch((err) => {
    console.error('[teams] could not import local teams:', err.message);
    return 0;
  });
  return { user: publicUser(user), importedTeams };
}

// Routes marked PUBLIC work without logging in; every other route needs a session and gets `user`.
const PUBLIC_ROUTE = true;
const routes = [
  ['GET', /^\/api\/state$/, async () => {
    const s = await getNflState();
    return { season: s.season, week: Number(s.display_week || s.week), seasonType: s.season_type };
  }, PUBLIC_ROUTE],

  // Called once a day by a Vercel Cron Job (vercel.json) so the free Supabase project never sits
  // idle long enough to be paused. It sends one query to the database. Logged out, Row Level
  // Security refuses it ("permission denied"), but Postgres still handled it, so it counts as
  // activity, and nobody's data is read or returned.
  ['GET', /^\/api\/keepalive$/, async () => {
    const { url, key, configured } = supabaseConfig();
    if (!configured) throw notConfiguredError();
    const res = await fetch(`${url}/rest/v1/teams?select=id&limit=1`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    const body = await res.json().catch(() => ({}));
    // 200 (rows visible) or Postgres's own "permission denied" both mean the database answered.
    const reached = res.ok || body?.code === '42501';
    if (!reached) throw Object.assign(new Error(`Supabase did not answer as expected (${res.status}${body?.message ? `: ${body.message}` : ''})`), { status: 502 });
    return { ok: true, database: 'reached', at: new Date().toISOString() };
  }, PUBLIC_ROUTE],

  // Accounts
  ['GET', /^\/api\/auth\/me$/, async ({ req, setCookie, cookieOpts }) => {
    const configured = supabaseConfig().configured;
    const user = configured ? await auth.userFromRequest(req, setCookie, cookieOpts) : null;
    return { configured, user: user && publicUser(user) };
  }, PUBLIC_ROUTE],
  ['POST', /^\/api\/auth\/signup$/, async ({ body, origin, ...ctx }) => {
    const { user, session } = await auth.signUp(body.email, body.password, `${origin}/`);
    // With email confirmation on (Supabase's default) there is no session until the link is opened.
    if (!session) return { needsConfirmation: true };
    return startSession(user, session, ctx);
  }, PUBLIC_ROUTE],
  ['POST', /^\/api\/auth\/login$/, async ({ body, ...ctx }) => {
    const { user, session } = await auth.signIn(body.email, body.password);
    return startSession(user, session, ctx);
  }, PUBLIC_ROUTE],
  // Links in Supabase emails (confirm address, reset password) land on the page with tokens in
  // the URL; the page passes them here so they can be stored in HttpOnly cookies.
  ['POST', /^\/api\/auth\/session$/, async ({ body, ...ctx }) => {
    const { user, session } = await auth.sessionFromTokens(body.access_token, body.refresh_token);
    return startSession(user, session, ctx);
  }, PUBLIC_ROUTE],
  ['POST', /^\/api\/auth\/forgot$/, async ({ body, origin }) => {
    await auth.sendPasswordReset(body.email, `${origin}/`);
    return { ok: true };
  }, PUBLIC_ROUTE],
  ['POST', /^\/api\/auth\/password$/, async ({ body, user }) => {
    await auth.updatePassword(user, body.password);
    return { ok: true };
  }],
  ['POST', /^\/api\/auth\/logout$/, async ({ req, setCookie, cookieOpts }) => {
    await auth.signOut(req);
    setCookie(auth.sessionCookies(null, cookieOpts));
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
    user,
  })],
  ['GET', /^\/api\/teams$/, async ({ user }) => (await teams.listTeams(user)).map(teams.publicTeam)],
  ['POST', /^\/api\/teams$/, async ({ body, user }) => {
    if (!body.name?.trim()) throw Object.assign(new Error('Team name is required'), { status: 400 });
    const { id, name, scoring, rosterSlots, benchSize, playerIds } = body;
    if (id) {
      const existing = await teams.getTeam(id, user);
      if (existing && existing.platform !== 'manual') {
        // Linked teams: only the scoring format can be overridden locally.
        return teams.publicTeam(await teams.upsertTeam({ id, scoring }, user));
      }
    }
    return teams.publicTeam(await teams.upsertTeam({ id, name: name.trim(), scoring, rosterSlots, benchSize, playerIds, platform: 'manual' }, user));
  }],
  ['DELETE', /^\/api\/teams\/([\w-]+)$/, async ({ params, user }) => {
    await teams.deleteTeam(params[0], user);
    return { ok: true };
  }],
  ['POST', /^\/api\/teams\/([\w-]+)\/sync$/, async ({ params, user }) => teams.publicTeam(await teams.syncTeam(params[0], user))],
  ['GET', /^\/api\/teams\/([\w-]+)\/dashboard$/, async ({ params, url, user }) => teams.buildDashboard(params[0], { week: url.searchParams.get('week') }, user)],
  ['GET', /^\/api\/teams\/([\w-]+)\/trade-setup$/, async ({ params, url, user }) => teams.tradeSetup(params[0], { week: url.searchParams.get('week') }, user)],
  ['POST', /^\/api\/teams\/([\w-]+)\/trade$/, async ({ params, body, user }) => teams.analyzeTeamTrade(params[0], {
    give: Array.isArray(body.give) ? body.give.map(String) : [],
    get: Array.isArray(body.get) ? body.get.map(String) : [],
    partnerId: body.partnerId || null,
    week: body.week,
  }, user)],

  // Sleeper
  ['POST', /^\/api\/sleeper\/leagues$/, async ({ body }) => sleeper.listLeagues(body.username, body.season)],
  ['POST', /^\/api\/sleeper\/import$/, async ({ body, user }) => teams.publicTeam(await teams.importTeam('sleeper', { username: body.username, leagueId: body.leagueId }, user))],

  // ESPN
  ['POST', /^\/api\/espn\/teams$/, async ({ body }) => espn.listTeams(body)],
  ['POST', /^\/api\/espn\/import$/, async ({ body, user }) => teams.publicTeam(await teams.importTeam('espn', body, user))],
];

async function serveStatic(res, pathname) {
  const file = path.normalize(path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'Forbidden' });
  try {
    const content = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(content);
  } catch {
    // Unknown paths get the app page (it does its own #/ routing).
    try {
      const index = await fs.readFile(INDEX_HTML);
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      res.end(index);
    } catch {
      // No copy of the page here: send the visitor to the CDN's copy instead of failing.
      res.writeHead(302, { Location: '/index.html' });
      res.end();
    }
  }
}

export async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (!url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname);
  return handleApi(req, res, url);
}

/** Only the /api part. */
export async function handleApi(req, res, url = new URL(req.url, `http://${req.headers.host}`)) {
  const route = routes.find(([method, re]) => method === req.method && re.test(url.pathname));
  if (!route) return send(res, 404, { error: 'Not found' });
  try {
    // Only accept JSON for writes: a plain HTML form on another site can't send this content type.
    if (req.method === 'POST' && !String(req.headers['content-type'] || '').startsWith('application/json')) {
      return send(res, 415, { error: 'Requests must be JSON' });
    }
    const cookies = [];
    const setCookie = (c) => {
      cookies.push(...[].concat(c));
      res.setHeader('Set-Cookie', cookies);
    };
    const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
    const origin = `${proto}://${req.headers.host}`;
    const cookieOpts = { secure: proto === 'https' };
    if (route[3] !== PUBLIC_ROUTE && !supabaseConfig().configured) throw notConfiguredError();
    const user = route[3] === PUBLIC_ROUTE ? null : await auth.userFromRequest(req, setCookie, cookieOpts);
    if (route[3] !== PUBLIC_ROUTE && !user) return send(res, 401, { error: 'Please log in.' });
    const body = req.method === 'POST' ? await readBody(req) : {};
    const params = url.pathname.match(route[1]).slice(1);
    send(res, 200, await route[2]({ url, body, params, user, req, setCookie, cookieOpts, origin }));
  } catch (err) {
    console.error(`[api] ${req.method} ${url.pathname}:`, err.message);
    send(res, err.status || 500, { error: err.message });
  }
}
