import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

import { listAccountNames } from '../src/auth.js';
import { createServer } from '../src/server.js';
import { clearAllSessions, createSession } from '../src/session.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const DEV_USER = process.env.APP_TEST_USER || listAccountNames()[0];
const DEV_PASSWORD = process.env.APP_TEST_PASSWORD || 'demo1234';

let server;
let baseUrl;

before(async () => {
  clearAllSessions();
  server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

// Design R8: without an explicit close, `node --test` hangs on the open handle.
after(async () => {
  clearAllSessions();
  if (server) await new Promise((resolve) => server.close(resolve));
});

function cookieHeader(response) {
  const cookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')].filter(Boolean);
  return cookies.map((value) => value.split(';')[0].trim()).join('; ');
}

function login(payload, extraHeaders = {}) {
  return fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

async function loginAndGetCookie() {
  const response = await login({ username: DEV_USER, password: DEV_PASSWORD });
  assert.equal(response.status, 200, 'dev credentials must be able to log in');
  const cookie = cookieHeader(response);
  assert.match(cookie, /^sid=[0-9a-f]{64}$/, 'login must issue an opaque sid cookie');
  return cookie;
}

function getItems(cookie) {
  return fetch(`${baseUrl}/api/items`, {
    headers: cookie ? { Cookie: cookie } : {},
    redirect: 'manual',
  });
}

test('AC-2.1 / QR-4: authenticated + empty collection returns 200 with items: [] (never null), repeatable', async () => {
  for (let round = 1; round <= 2; round += 1) {
    const cookie = await loginAndGetCookie();
    const response = await getItems(cookie);

    assert.equal(response.status, 200, `round ${round}: empty collection must be a success`);
    const body = await response.json();

    assert.ok(Object.prototype.hasOwnProperty.call(body, 'items'), 'response must carry an items key');
    assert.notEqual(body.items, null, 'empty collection must not be null (AC-2.1)');
    assert.ok(Array.isArray(body.items), 'items must be an array');
    assert.equal(body.items.length, 0, 'dev fixture must stay empty for deterministic empty state (QR-4)');
  }
});

test('AC-2.2: no cookie / bogus cookie / expired cookie all return 401 and no business data', async () => {
  const bogus = `sid=${'a'.repeat(64)}`;
  const expired = `sid=${createSession(DEV_USER, { ttlMs: -1000 })}`;

  for (const [label, cookie] of [['missing', ''], ['bogus', bogus], ['expired', expired]]) {
    const response = await getItems(cookie);
    assert.equal(response.status, 401, `${label} credential must be rejected with 401`);

    const body = await response.json();
    assert.equal(body.error, 'unauthenticated');
    assert.equal(Object.prototype.hasOwnProperty.call(body, 'items'), false, `${label}: must not return a collection`);
  }
});

test('AC-2.3 / R6: login issues a reusable HttpOnly, SameSite=Lax cookie without Secure', async () => {
  const response = await login({ username: DEV_USER, password: DEV_PASSWORD });
  assert.equal(response.status, 200);

  const raw = response.headers.getSetCookie().join(';');
  assert.match(raw, /HttpOnly/, 'cookie must be HttpOnly');
  assert.match(raw, /SameSite=Lax/, 'cookie must be SameSite=Lax');
  assert.doesNotMatch(raw, /Secure/i, 'cookie must NOT be Secure or http:// would drop it and break reload');

  const cookie = cookieHeader(response);
  const items = await getItems(cookie);
  assert.equal(items.status, 200, 'the issued cookie must authenticate a follow-up request');
});

test('AC-2.4: invalid credentials return 401 without issuing a session, identical for unknown user and wrong password', async () => {
  const wrongPassword = await login({ username: DEV_USER, password: 'definitely-wrong' });
  assert.equal(wrongPassword.status, 401);
  assert.equal(wrongPassword.headers.getSetCookie().length, 0, 'failed login must not issue a cookie');
  const wrongPasswordBody = await wrongPassword.json();

  const unknownUser = await login({ username: 'no-such-user', password: 'definitely-wrong' });
  assert.equal(unknownUser.status, 401);
  assert.equal(unknownUser.headers.getSetCookie().length, 0, 'failed login must not issue a cookie');
  const unknownUserBody = await unknownUser.json();

  assert.deepEqual(unknownUserBody, wrongPasswordBody, 'error body must not reveal whether the account exists');
});

test('contract: malformed login payloads return 400 bad_request', async () => {
  const missingFields = await login({ username: DEV_USER });
  assert.equal(missingFields.status, 400);
  assert.equal((await missingFields.json()).error, 'bad_request');

  const brokenJson = await login('{"username":');
  assert.equal(brokenJson.status, 400);

  const emptyBody = await login('');
  assert.equal(emptyBody.status, 400);
});

test('AC-2.5 / QR-6: no clear-text password is persisted in the credential fixture', () => {
  const raw = readFileSync(path.join(ROOT, 'fixtures', 'user.json'), 'utf8');
  assert.doesNotMatch(raw, /"password"/, 'fixture must not contain a password field');
  assert.equal(raw.includes(DEV_PASSWORD), false, 'fixture must not contain the clear-text password');
  assert.match(raw, /"salt"\s*:/);
  assert.match(raw, /"hash"\s*:/);
});

test('QR-7: unauthenticated GET / is a bodiless 302 to /login and never ships protected HTML', async () => {
  const response = await fetch(`${baseUrl}/`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/login');

  const html = await response.text();
  assert.equal(html, '', 'redirect response must have an empty body');
  assert.equal(html.includes('empty-state'), false, 'no empty state may reach an unauthenticated client');
});

test('QR-7: authenticated GET / renders a loading shell without any empty-state or error-state node', async () => {
  const cookie = await loginAndGetCookie();
  const response = await fetch(`${baseUrl}/`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);

  const html = await response.text();
  assert.match(html, /data-testid="home"/);
  assert.match(html, /data-state="loading"/);
  assert.match(html, /data-testid="data-list"/);
  assert.equal(html.includes('data-testid="empty-state"'), false, 'empty state must be created by JS only');
  assert.equal(html.includes('data-testid="error-state"'), false, 'error state must be created by JS only');
});

test('QR-1: load failure yields 500 load_failed and cannot be confused with an empty collection', async () => {
  const cookie = await loginAndGetCookie();

  const failure = await fetch(`${baseUrl}/api/items?simulate=error`, { headers: { Cookie: cookie } });
  assert.equal(failure.status, 500);
  const failureBody = await failure.json();
  assert.equal(failureBody.error, 'load_failed');
  assert.equal(Object.prototype.hasOwnProperty.call(failureBody, 'items'), false, 'error response must not look like an empty list');

  const unauthenticated = await fetch(`${baseUrl}/api/items?simulate=error`, { redirect: 'manual' });
  assert.equal(unauthenticated.status, 401, 'auth is decided before fault injection');
});

test('QR-1 / D6: ?simulate=error is disabled when NODE_ENV=production', async () => {
  const cookie = await loginAndGetCookie();
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const response = await fetch(`${baseUrl}/api/items?simulate=error`, { headers: { Cookie: cookie } });
    assert.equal(response.status, 200, 'production must ignore the fault-injection switch');
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('logout is idempotent and invalidates the session', async () => {
  const cookie = await loginAndGetCookie();

  const first = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST', headers: { Cookie: cookie } });
  assert.equal(first.status, 204);
  assert.equal(first.headers.getSetCookie().length, 1, 'logout must clear the cookie');

  const again = await fetch(`${baseUrl}/api/auth/logout`, { method: 'POST' });
  assert.equal(again.status, 204, 'logout without a session is still 204');

  const afterLogout = await getItems(cookie);
  assert.equal(afterLogout.status, 401, 'the revoked sid must stop working');
});

test('static assets and healthz are served', async () => {
  const health = await fetch(`${baseUrl}/healthz`);
  assert.equal(health.status, 200);
  assert.equal(await health.text(), 'ok');

  for (const asset of ['/assets/app.js', '/assets/styles.css']) {
    const response = await fetch(`${baseUrl}${asset}`);
    assert.equal(response.status, 200, `${asset} must be served`);
  }

  const missing = await fetch(`${baseUrl}/assets/nope.js`);
  assert.equal(missing.status, 404);

  const loginPage = await fetch(`${baseUrl}/login`);
  assert.equal(loginPage.status, 200);
  const html = await loginPage.text();
  for (const testId of ['login-username', 'login-password', 'login-submit', 'login-error']) {
    assert.ok(html.includes(`data-testid="${testId}"`), `login page must expose ${testId}`);
  }
});
