// Accounts and login sessions. Passwords are never stored: each is hashed with scrypt and a
// random salt. A session is a random token kept in an HttpOnly cookie; only its SHA-256 hash
// is saved on disk, so a copy of data/sessions.json can't be used to log in.
import crypto from 'node:crypto';
import { readJsonFile, writeJsonFile } from './util.js';

const USERS_FILE = 'users.json';
const SESSIONS_FILE = 'sessions.json';
export const SESSION_COOKIE = 'ffa_session';
export const SESSION_DAYS = 30;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

// ---------- pure helpers (unit tested) ----------

export function validateUsername(username) {
  const u = String(username ?? '').trim();
  if (u.length < 3 || u.length > 30) return 'Username must be 3–30 characters.';
  if (!/^[a-zA-Z0-9_.-]+$/.test(u)) return 'Username can only use letters, numbers, dots, dashes and underscores.';
  return null;
}

export function validatePassword(password) {
  const p = String(password ?? '');
  if (p.length < 8) return 'Password must be at least 8 characters.';
  if (p.length > 200) return 'Password is too long.';
  return null;
}

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }).toString('hex');
  return { salt, hash };
}

export function verifyPassword(password, salt, expectedHash) {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    if (key) out[key] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionCookie(token, { clear = false } = {}) {
  const maxAge = clear ? 0 : SESSION_DAYS * 24 * 60 * 60;
  return `${SESSION_COOKIE}=${clear ? '' : token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

// ---------- storage ----------

let sessions = null; // { [tokenHash]: { userId, expires } }

async function loadSessions() {
  if (!sessions) sessions = await readJsonFile(SESSIONS_FILE, {});
  return sessions;
}

async function saveSessions() {
  // Drop expired sessions whenever we write.
  const now = Date.now();
  for (const [k, s] of Object.entries(sessions)) if (s.expires < now) delete sessions[k];
  await writeJsonFile(SESSIONS_FILE, sessions);
}

export async function listUsers() {
  return readJsonFile(USERS_FILE, []);
}

const publicUser = (u) => ({ id: u.id, username: u.username, createdAt: u.createdAt });

// Slow down password guessing: after 5 wrong tries for a username, wait a minute.
const failures = new Map(); // key -> { count, until }
function checkLockout(key) {
  const f = failures.get(key);
  if (f && f.until > Date.now()) {
    const secs = Math.ceil((f.until - Date.now()) / 1000);
    throw Object.assign(new Error(`Too many wrong passwords. Try again in ${secs} seconds.`), { status: 429 });
  }
}
function recordFailure(key) {
  const f = failures.get(key) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= 5) {
    f.until = Date.now() + 60 * 1000;
    f.count = 0;
  }
  failures.set(key, f);
}

/** Create an account. Returns { user, isFirstUser }. */
export async function createUser(username, password) {
  const uErr = validateUsername(username);
  const pErr = validatePassword(password);
  if (uErr || pErr) throw Object.assign(new Error(uErr || pErr), { status: 400 });
  const users = await listUsers();
  const name = username.trim();
  if (users.some((u) => u.username.toLowerCase() === name.toLowerCase())) {
    throw Object.assign(new Error('That username is taken.'), { status: 409 });
  }
  const { salt, hash } = hashPassword(password);
  const user = { id: crypto.randomUUID(), username: name, salt, passwordHash: hash, createdAt: new Date().toISOString() };
  users.push(user);
  await writeJsonFile(USERS_FILE, users);
  return { user: publicUser(user), isFirstUser: users.length === 1 };
}

export async function authenticate(username, password) {
  const key = String(username ?? '').trim().toLowerCase();
  checkLockout(key);
  const user = (await listUsers()).find((u) => u.username.toLowerCase() === key);
  // Hash even for unknown usernames so the response time doesn't reveal which usernames exist.
  const ok = user ? verifyPassword(password ?? '', user.salt, user.passwordHash) : (hashPassword(password ?? ''), false);
  if (!ok) {
    recordFailure(key);
    throw Object.assign(new Error('Wrong username or password.'), { status: 401 });
  }
  failures.delete(key);
  return publicUser(user);
}

export async function createSession(userId) {
  await loadSessions();
  const token = crypto.randomBytes(32).toString('base64url');
  sessions[sha256(token)] = { userId, expires: Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000 };
  await saveSessions();
  return token;
}

export async function userFromRequest(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;
  await loadSessions();
  const s = sessions[sha256(token)];
  if (!s || s.expires < Date.now()) return null;
  const user = (await listUsers()).find((u) => u.id === s.userId);
  return user ? publicUser(user) : null;
}

export async function destroySession(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return;
  await loadSessions();
  delete sessions[sha256(token)];
  await saveSessions();
}
