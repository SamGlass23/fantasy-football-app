// Unit tests for the account helpers. Run with: npm test
import assert from 'node:assert/strict';
import { validateUsername, validatePassword, hashPassword, verifyPassword, parseCookies, sessionCookie, SESSION_COOKIE } from '../src/auth.js';

let n = 0;
function test(name, fn) {
  fn();
  n++;
  console.log(`ok - ${name}`);
}

test('usernames: length and allowed characters', () => {
  assert.equal(validateUsername('sam_g.23'), null);
  assert.match(validateUsername('ab'), /3–30/);
  assert.match(validateUsername('x'.repeat(31)), /3–30/);
  assert.match(validateUsername('sam glass'), /letters, numbers/);
  assert.match(validateUsername(undefined), /3–30/);
});

test('passwords: at least 8 characters', () => {
  assert.equal(validatePassword('longenough'), null);
  assert.match(validatePassword('short'), /at least 8/);
  assert.match(validatePassword('x'.repeat(201)), /too long/);
});

test('password hashing: right password verifies, wrong one does not', () => {
  const { salt, hash } = hashPassword('correct horse');
  assert.notEqual(hash, 'correct horse');
  assert.ok(verifyPassword('correct horse', salt, hash));
  assert.ok(!verifyPassword('Correct horse', salt, hash));
});

test('password hashing: same password gets a different salt each time', () => {
  const a = hashPassword('samepassword');
  const b = hashPassword('samepassword');
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
});

test('cookie header parsing', () => {
  assert.deepEqual(parseCookies('a=1; ffa_session=abc%3D; theme=dark'), { a: '1', ffa_session: 'abc=', theme: 'dark' });
  assert.deepEqual(parseCookies(''), {});
  assert.deepEqual(parseCookies(undefined), {});
});

test('session cookie is HttpOnly and clearing it expires it', () => {
  const c = sessionCookie('tok');
  assert.ok(c.startsWith(`${SESSION_COOKIE}=tok;`));
  assert.match(c, /HttpOnly/);
  assert.match(c, /SameSite=Lax/);
  assert.match(sessionCookie('', { clear: true }), /Max-Age=0/);
});

console.log(`\n${n} tests passed`);
