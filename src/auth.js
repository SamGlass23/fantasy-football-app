// Accounts, through Supabase Auth. Supabase stores and checks passwords and sends the
// confirmation and password-reset emails. This server keeps the user's Supabase tokens in
// HttpOnly cookies, so page scripts never see them, and refreshes them when they expire.
import { supabaseFetch, supabaseConfig } from './supabase.js';

export const ACCESS_COOKIE = 'ffa_at';
export const REFRESH_COOKIE = 'ffa_rt';
export const SESSION_DAYS = 30;

// ---------- pure helpers (unit tested) ----------

export function validateEmail(email) {
  const e = String(email ?? '').trim();
  if (!e) return 'Enter your email address.';
  if (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return 'That doesn\'t look like an email address.';
  return null;
}

export function validatePassword(password) {
  const p = String(password ?? '');
  if (p.length < 8) return 'Password must be at least 8 characters.';
  if (p.length > 72) return 'Password must be 72 characters or fewer.';
  return null;
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* ignore malformed cookie */
    }
  }
  return out;
}

export function buildCookie(name, value, maxAgeSeconds, { secure = false } = {}) {
  return `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

/** Set-Cookie headers for a Supabase session, or for logging out when session is null. */
export function sessionCookies(session, opts) {
  if (!session) return [buildCookie(ACCESS_COOKIE, '', 0, opts), buildCookie(REFRESH_COOKIE, '', 0, opts)];
  const maxAge = SESSION_DAYS * 24 * 60 * 60;
  // The access token itself expires after about an hour; the refresh token renews it.
  return [buildCookie(ACCESS_COOKIE, session.access_token, maxAge, opts), buildCookie(REFRESH_COOKIE, session.refresh_token, maxAge, opts)];
}

/** Expiry time (ms) inside a Supabase access token (a JWT), or null if it can't be read. */
export function tokenExpiry(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

const toUser = (u, token) => ({ id: u.id, email: u.email, token });

function check(email, password) {
  const err = validateEmail(email) || validatePassword(password);
  if (err) throw Object.assign(new Error(err), { status: 400 });
}

// ---------- Supabase Auth calls ----------

/** Returns { user, session } — session is null when Supabase wants the email confirmed first. */
export async function signUp(email, password, redirectTo) {
  check(email, password);
  const q = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : '';
  const data = await supabaseFetch(`/auth/v1/signup${q}`, { method: 'POST', body: { email: email.trim(), password } });
  if (data?.access_token) return { user: toUser(data.user, data.access_token), session: data };
  return { user: null, session: null };
}

export async function signIn(email, password) {
  const e = validateEmail(email);
  if (e || !password) throw Object.assign(new Error(e || 'Enter your password.'), { status: 400 });
  const session = await supabaseFetch('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: email.trim(), password } });
  return { user: toUser(session.user, session.access_token), session };
}

/** For links from Supabase emails: the browser hands over the tokens from the link. */
export async function sessionFromTokens(accessToken, refreshToken) {
  if (!accessToken || !refreshToken) throw Object.assign(new Error('That link is missing its login details. Request a new one.'), { status: 400 });
  try {
    const u = await supabaseFetch('/auth/v1/user', { token: accessToken });
    return { user: toUser(u, accessToken), session: { access_token: accessToken, refresh_token: refreshToken } };
  } catch (err) {
    if (err.status !== 401) throw err;
  }
  // The link's access token has run out (they last about an hour); the refresh token may still work.
  try {
    const session = await supabaseFetch('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: refreshToken } });
    return { user: toUser(session.user, session.access_token), session };
  } catch (err) {
    if (err.status === 400 || err.status === 401) throw Object.assign(new Error('That email link has expired. Log in, or request a new link.'), { status: 401 });
    throw err;
  }
}

export async function sendPasswordReset(email, redirectTo) {
  const e = validateEmail(email);
  if (e) throw Object.assign(new Error(e), { status: 400 });
  const q = redirectTo ? `?redirect_to=${encodeURIComponent(redirectTo)}` : '';
  await supabaseFetch(`/auth/v1/recover${q}`, { method: 'POST', body: { email: email.trim() } });
}

export async function updatePassword(user, password) {
  const err = validatePassword(password);
  if (err) throw Object.assign(new Error(err), { status: 400 });
  await supabaseFetch('/auth/v1/user', { method: 'PUT', token: user.token, body: { password } });
}

export async function signOut(req) {
  const token = parseCookies(req.headers.cookie)[ACCESS_COOKIE];
  verified.delete(token);
  if (token) await supabaseFetch('/auth/v1/logout', { method: 'POST', token }).catch(() => {});
}

// Checking a token means a round trip to Supabase, so remember good ones for a minute.
const verified = new Map(); // access token -> { user, until }
const VERIFY_CACHE_MS = 60 * 1000;

/**
 * The logged-in user for this request ({ id, email, token }), or null. Renews an expired
 * access token with the refresh token and hands new cookies to setCookies.
 */
export async function userFromRequest(req, setCookies, cookieOpts) {
  if (!supabaseConfig().configured) return null;
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[ACCESS_COOKIE];
  const refresh = cookies[REFRESH_COOKIE];
  if (!token && !refresh) return null;

  const hit = token && verified.get(token);
  if (hit && hit.until > Date.now()) return hit.user;

  // Renew a little before the token runs out, so it can't expire halfway through a request.
  const exp = token ? tokenExpiry(token) : null;
  const fresh = token && (exp === null || exp - 30_000 > Date.now());
  if (fresh) {
    try {
      const u = await supabaseFetch('/auth/v1/user', { token });
      const user = toUser(u, token);
      remember(token, user);
      return user;
    } catch (err) {
      if (err.status !== 401) throw err; // Supabase down etc. — don't log the user out for that
    }
  }
  if (!refresh) return null;
  try {
    const session = await supabaseFetch('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: refresh } });
    setCookies?.(sessionCookies(session, cookieOpts));
    const user = toUser(session.user, session.access_token);
    remember(session.access_token, user);
    return user;
  } catch (err) {
    if (err.status === 400 || err.status === 401) {
      setCookies?.(sessionCookies(null, cookieOpts));
      return null;
    }
    throw err;
  }
}

function remember(token, user) {
  const exp = tokenExpiry(token);
  const until = Math.min(Date.now() + VERIFY_CACHE_MS, exp ? exp - 30_000 : Infinity);
  verified.set(token, { user, until });
  if (verified.size > 1000) verified.delete(verified.keys().next().value);
}
