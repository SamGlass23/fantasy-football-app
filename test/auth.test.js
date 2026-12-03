// Unit tests for the account helpers and team row mapping. Run with: npm test
import assert from 'node:assert/strict';
import { validateEmail, validatePassword, parseCookies, buildCookie, sessionCookies, tokenExpiry, ACCESS_COOKIE, REFRESH_COOKIE } from '../src/auth.js';
import { supabaseErrorMessage } from '../src/supabase.js';
import { fromRow, toRow, publicTeam } from '../src/teams.js';

let n = 0;
function test(name, fn) {
  fn();
  n++;
  console.log(`ok - ${name}`);
}

test('emails: basic shape check', () => {
  assert.equal(validateEmail('coach@example.com'), null);
  assert.match(validateEmail(''), /Enter your email/);
  assert.match(validateEmail('not-an-email'), /doesn't look like/);
  assert.match(validateEmail('a b@c.com'), /doesn't look like/);
});

test('passwords: 8 to 72 characters', () => {
  assert.equal(validatePassword('longenough'), null);
  assert.match(validatePassword('short'), /at least 8/);
  assert.match(validatePassword('x'.repeat(73)), /72/);
});

test('cookie header parsing', () => {
  assert.deepEqual(parseCookies('a=1; ffa_at=abc%3D; theme=dark'), { a: '1', ffa_at: 'abc=', theme: 'dark' });
  assert.deepEqual(parseCookies(''), {});
  assert.deepEqual(parseCookies(undefined), {});
  assert.deepEqual(parseCookies('bad=%E0%A4%A'), {});
});

test('session cookies are HttpOnly, Secure only on https, and logout clears both', () => {
  const [at, rt] = sessionCookies({ access_token: 'A', refresh_token: 'R' });
  assert.ok(at.startsWith(`${ACCESS_COOKIE}=A;`) && rt.startsWith(`${REFRESH_COOKIE}=R;`));
  assert.match(at, /HttpOnly/);
  assert.match(at, /SameSite=Lax/);
  assert.doesNotMatch(at, /Secure/);
  assert.match(buildCookie('x', 'y', 10, { secure: true }), /; Secure$/);
  for (const c of sessionCookies(null)) assert.match(c, /Max-Age=0/);
});

test('Supabase errors become readable messages', () => {
  assert.equal(supabaseErrorMessage({ error_code: 'invalid_credentials', msg: 'Invalid login credentials' }, 400), 'Wrong email or password.');
  assert.match(supabaseErrorMessage({ error: 'invalid_grant', error_description: 'Email not confirmed' }, 400), /Confirm your email/);
  assert.match(supabaseErrorMessage({ msg: 'User already registered' }, 422), /already exists/);
  assert.equal(supabaseErrorMessage({ message: 'something else' }, 400), 'something else');
});

test('team <-> database row mapping round-trips and keeps columns out of data', () => {
  const team = { id: 'x', ownerId: 'u', name: 'Squad', platform: 'espn', scoring: 'ppr', playerIds: ['1'], link: { leagueId: 5, espnS2: 'secret' } };
  const row = toRow(team);
  assert.equal(row.name, 'Squad');
  assert.equal(row.platform, 'espn');
  assert.deepEqual(Object.keys(row.data).sort(), ['link', 'playerIds', 'scoring']);
  const back = fromRow({ ...row, id: 'x', owner_id: 'u', created_at: 't0', updated_at: 't1' });
  assert.equal(back.id, 'x');
  assert.deepEqual(back.playerIds, ['1']);
  const pub = publicTeam(back);
  assert.equal(pub.link.espnS2, undefined);
  assert.equal(pub.ownerId, undefined);
});

test('reads the expiry time out of an access token', () => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  assert.equal(tokenExpiry(`${b64({ alg: 'HS256' })}.${b64({ exp: 1700000000 })}.sig`), 1700000000000);
  assert.equal(tokenExpiry('not-a-jwt'), null);
  assert.equal(tokenExpiry(undefined), null);
});

console.log(`\n${n} tests passed`);
