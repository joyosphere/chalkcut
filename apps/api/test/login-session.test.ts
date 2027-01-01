import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID, randomUUIDv7 } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { after, before, beforeEach, test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { recordReceipt } from '@chalkcut/clip-library/server/record-receipt';
import { customFetch } from 'openid-client';
import pg from 'pg';
import { buildApi, buildRegistrationApi } from '../checkin.js';
import { issueStickerLabel } from '../issue-sticker-label.js';
import type { TrialPrinter, TrialReporter } from '../nfc-checkin/types.js';
import { mediaStore, memberClips } from './fixtures/member-clips.js';
import { localIssuer } from './local-issuer.js';
import { listen, loopback, trialTls } from './support/station-https.js';
import { stationQueue } from './support/station-queue.js';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Use npm test for a private PostgreSQL cluster');
const connection = { host, database: 'postgres', port: 5432, user: 'fixture' };
const db = new pg.Pool(connection);
const route = '/api/gyms/theclimb-seongsu/auth/google', page = '/gyms/theclimb-seongsu/checkin';
const provider = await localIssuer();
const pendingAtExchange: (number | null)[] = [];
function monitoredProvider() {
  const config = provider.configure();
  config[customFetch] = async (url, init) => {
    if (url.endsWith('/token')) pendingAtExchange.push((await db.query('SELECT FROM login_attempts')).rowCount);
    return fetch(url, init as RequestInit);
  };
  return config;
}
const issuedAt = Date.parse('2026-11-25T08:00:00Z'), ttl = 7 * 24 * 3600;
let now = issuedAt, base: string;
const diagnostics: unknown[] = [];
const otherGym = 'other-label-gym';
let codeA: string, codeB: string, codeC: string;
const options = { db, gym: 'theclimb-seongsu', codes: new Set<string>(), now: () => new Date(now),
  login: { config: monitoredProvider(), origin: new URL('https://checkin.example'), sessionSeconds: ttl,
    report: (event: unknown) => { diagnostics.push(event); } } };
const api = await buildApi({ ...options, openClipMedia: mediaStore().openClipMedia });
before(async () => {
  await db.query(readFileSync(new URL('../../nfc-checkin/station-trial.sql', import.meta.url), 'utf8'));
  await db.query('INSERT INTO gyms (slug) VALUES ($1)', [otherGym]);
  await api.listen(0, '127.0.0.1'); base = await api.getUrl();
});
async function issue(gym = options.gym, at = now) {
  const requestId = randomUUID();
  const label = await issueStickerLabel({ db, now: () => new Date(at) }, gym, requestId);
  assert.equal(label.status, 'issued');
  return { ...label, requestId };
}
beforeEach(async () => {
  // Every table that references users must be listed, or PostgreSQL refuses to truncate it.
  await db.query('TRUNCATE print_jobs, print_grant_uses, sticker_issuances, tap_grants, login_attempts, issued_sticker_labels, clip_objects, clips, sticker_claims, device_session_links, device_sessions, sessions, auth_identities, users');
  pendingAtExchange.length = 0;
  now = issuedAt; provider.setSubject('member-a'); diagnostics.length = 0;
  provider.setEmailClaims({ email: 'ignored@example.invalid' });
  options.codes.clear();
  [codeA, codeB, codeC] = [(await issue()).qrCode, (await issue()).qrCode, (await issue()).qrCode].sort();
});
after(async () => { await api.close(); await provider.close(); await db.end(); });

function required(value: string | null) {
  assert.ok(value, 'expected a non-empty redirect field');
  return value;
}
async function begin(at: string, cancel = false, from = '') {
  const start = await fetch(at + route + from, { redirect: 'manual' });
  assert.equal(start.status, 302, 'login begins in the configured check-in app');
  const location = new URL(required(start.headers.get('location')));
  assert.equal(location.searchParams.get('scope'), 'openid email');
  assert.equal(location.searchParams.get('redirect_uri'), new URL(`${route}/callback`, options.login.origin).href);
  const back = cancel ? new URL(required(location.searchParams.get('redirect_uri'))) :
    new URL(required((await fetch(location, { redirect: 'manual' })).headers.get('location')));
  if (cancel) {
    back.searchParams.set('error', 'access_denied');
    back.searchParams.set('state', required(location.searchParams.get('state')));
  }
  const cookie = start.headers.getSetCookie()[0];
  assert.ok(cookie.split('; ').includes('Max-Age=300'));
  return { path: back.pathname + back.search, cookie: cookie.split(';')[0] };
}
function finish(at: string, { path, cookie }: { path: string; cookie: string }) {
  return fetch(at + path, { redirect: 'manual', headers: { cookie } });
}
async function callback(cancel = false, from = '') {
  return finish(base, await begin(base, cancel, from));
}
async function login(from = '', to = `${page}/sticker`) {
  const res = await callback(false, from);
  assert.equal(res.status, 302, 'verified callback redirects to the screen the login started from');
  assert.equal(res.headers.get('location'), to);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const cookies = res.headers.getSetCookie();
  assert.ok(cookies.some(c => c.startsWith('__Host-checkin-login=;') && c.includes('Max-Age=0')));
  const cookie = cookies.find(c => c.startsWith('__Host-checkin-session='));
  assert.ok(cookie, 'service session cookie was issued');
  for (const attr of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=604800']) assert.ok(cookie.split('; ').includes(attr), attr);
  assert.doesNotMatch(cookie, /Domain=/i);
  return cookie.split(';')[0];
}
const hash = (cookie: string) => createHash('sha256').update(cookie.split('=')[1]).digest('hex');
async function claim(cookie: string, code = codeA, owner = 'legacy-owner', origin = base) {
  const response = await fetch(`${origin}/api/check-in`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ code, owner, owner_user_id: owner, userId: owner, gym: 'elsewhere', gym_id: -1,
      registered_on: '1900-01-01', registered_at: '1900-01-01T00:00:00Z' }) });
  assert.equal(response.headers.get('x-sign-in'), null);
  assert.ok((await response.text()) === '');
  for (const value of response.headers.values()) {
    assert.ok(!value.includes(owner) && !value.includes(options.gym) && !value.includes(otherGym));
    assert.ok(!/[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i.test(value));
  }
  return response.status;
}

test('L3-1: an issued QR belongs only to the scanning session at the injected gym and time', async t => {
  const cookie = await login();
  const settings = { ...options, gym: otherGym };
  const app = await buildApi(settings);
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  now = Date.parse('2026-11-25T15:00:00Z');
  const { qrCode } = await issue(otherGym);
  assert.equal(await claim('', qrCode, 'forged', origin), 401);
  assert.equal((await db.query('SELECT FROM sticker_claims')).rowCount, 0);
  now += 1;
  assert.equal(await claim(cookie, qrCode, 'forged', origin), 201);
  const member = (await db.query('SELECT user_id FROM sessions')).rows[0].user_id;
  const saved = await db.query(`SELECT slug, registered_on::text, registered_at, code = $1 AS matched, owner, owner_user_id
    FROM sticker_claims JOIN gyms ON id = gym_id`, [qrCode]);
  assert.deepEqual(saved.rows, [{ slug: otherGym, registered_on: '2026-11-26', registered_at: new Date(now),
    matched: true, owner: member, owner_user_id: member }]);
});

test('L3-2: neither a static list nor a marker, request ID, foreign gym, prior day or future issue authorizes a scan', async () => {
  const cookie = await login();
  now = Date.parse('2026-11-25T15:00:00Z');
  const current = await issue();
  const invalid = ['A1', '0'.repeat(32), String(current.markerId), current.requestId,
    (await issue(otherGym)).qrCode, (await issue(options.gym, now - 1)).qrCode, (await issue(options.gym, now + 1)).qrCode];
  for (const code of invalid) options.codes.add(code);
  const statuses = await Promise.all(invalid.map(code => claim(cookie, code)));
  assert.deepEqual(statuses, [404, 404, 404, 404, 404, 404, 404]);
  assert.equal(await claim(cookie, '1'.repeat(32)), 404);
  assert.equal(await claim(cookie, '\0'), 404);
  assert.equal((await db.query('SELECT FROM sticker_claims')).rowCount, 0);
  assert.deepEqual(diagnostics, []);
});

test('L3-2: an unissued legacy claim stays private even for a listed code', async () => {
  const code = 'd'.repeat(32);
  options.codes.add(code);
  await db.query(`INSERT INTO sticker_claims (gym_id, registered_on, code, owner)
    SELECT id, '2026-11-25', $1, 'previous-owner' FROM gyms WHERE slug = $2`, [code, options.gym]);
  assert.equal(await claim(await login(), code), 404);
  assert.deepEqual((await db.query('SELECT owner, owner_user_id FROM sticker_claims')).rows,
    [{ owner: 'previous-owner', owner_user_id: null }]);
});

test('first and repeat logins issue fresh hash-only sessions for the same member; another subject stays separate', async () => {
  provider.setEmailClaims({ email: 'initial@example.invalid', email_verified: true });
  const first = await login();
  provider.setEmailClaims({ email: 'shared@example.invalid', email_verified: true });
  const repeat = await login();
  provider.setSubject('member-b'); // Both identities have the same email at this issuer.
  const other = await login();
  assert.ok(first !== repeat);
  const { rows } = await db.query(`SELECT i.subject, s.token_hash, s.user_id, s.expires_at FROM sessions s
    JOIN auth_identities i ON s.user_id = i.user_id WHERE i.issuer = $1`, [provider.issuer]);
  assert.equal(rows.length, 3);
  const members = [first, repeat, other].map(cookie => {
    const row = rows.find(r => r.token_hash === hash(cookie));
    assert.ok(row, 'only the SHA-256 digest of each fresh cookie is persisted');
    assert.equal(row.expires_at.getTime(), issuedAt + ttl * 1000);
    return row;
  });
  assert.deepEqual(members.map(r => r.subject), ['member-a', 'member-a', 'member-b']);
  assert.equal(members[0].user_id, members[1].user_id);
  assert.notEqual(members[0].user_id, members[2].user_id);
  const a = members[0].user_id, b = members[2].user_id;
  assert.equal(await claim(first, codeA, b), 201);
  assert.equal(await claim(other, codeA, b), 409);
  assert.equal(await claim(other, codeB, a), 201);
  const saved = await db.query(`SELECT g.slug, c.code, c.owner, c.owner_user_id FROM sticker_claims c
    JOIN gyms g ON g.id = c.gym_id ORDER BY c.code`);
  assert.ok(isDeepStrictEqual(saved.rows, [
    { slug: 'theclimb-seongsu', code: codeA, owner: a, owner_user_id: a },
    { slug: 'theclimb-seongsu', code: codeB, owner: b, owner_user_id: b },
  ]));
  assert.deepEqual(diagnostics, []);
});

test('only the session links a member when legacy and generic owners equal the same UUID', async t => {
  const cookie = await login();
  const id = (await db.query('SELECT user_id FROM sessions')).rows[0].user_id;
  await db.query(`INSERT INTO sticker_claims (gym_id, registered_on, registered_at, code, owner)
    SELECT id, '2026-11-25', NULL, $2, $1 FROM gyms WHERE slug = 'theclimb-seongsu'`, [id, codeA]);
  const generic = await buildRegistrationApi({ db, codes: new Set([codeB]), now: options.now,
    gym: 'theclimb-seongsu', authenticate: async () => id });
  t.after(() => generic.close());
  await generic.listen(0, '127.0.0.1');
  assert.equal(await claim(cookie, codeB, id, await generic.getUrl()), 201);
  assert.equal(await claim(cookie, codeA), 409);
  assert.equal(await claim(cookie, codeB), 409);
  assert.equal(await claim(cookie, codeC), 201);
  const saved = await db.query('SELECT code, owner, owner_user_id, registered_at FROM sticker_claims ORDER BY code');
  assert.ok(isDeepStrictEqual(saved.rows, [
    { code: codeA, owner: id, owner_user_id: null, registered_at: null },
    { code: codeB, owner: id, owner_user_id: null, registered_at: new Date(now) },
    { code: codeC, owner: id, owner_user_id: id, registered_at: new Date(now) },
  ]));
});

test('a valid session cannot register an unknown code or at a missing gym', async t => {
  const cookie = await login();
  assert.equal(await claim(cookie, 'unknown'), 404);
  await db.query("UPDATE gyms SET slug = 'fixture-absent' WHERE slug = 'theclimb-seongsu'");
  t.after(() => db.query("UPDATE gyms SET slug = 'theclimb-seongsu' WHERE slug = 'fixture-absent'"));
  assert.equal(await claim(cookie), 404);
  assert.equal((await db.query('SELECT * FROM sticker_claims')).rowCount, 0);
});

test('two concurrent sessions leave only the winning member in both owner columns', async () => {
  const a = await login();
  provider.setSubject('member-b');
  const b = await login();
  const members = (await db.query('SELECT user_id FROM auth_identities ORDER BY subject')).rows;
  assert.notEqual(members[0].user_id, members[1].user_id);
  const gate = await db.connect();
  let requests: Promise<PromiseSettledResult<number>[]> | undefined;
  try {
    await gate.query('BEGIN');
    // Hold both inserts until the two independent HTTP requests have reached PostgreSQL.
    await gate.query('LOCK TABLE sticker_claims IN SHARE MODE');
    requests = Promise.allSettled([claim(a), claim(b)]);
    const deadline = Date.now() + 5000;
    for (;;) {
      const { rowCount } = await gate.query(`SELECT pid FROM pg_locks WHERE relation = 'sticker_claims'::regclass
        AND NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`);
      if (rowCount === 2) break;
      assert.ok(Date.now() < deadline, 'both registrations must reach the insert');
      await delay(10);
    }
  } finally {
    await gate.query('ROLLBACK');
    gate.release();
    await requests;
  }
  const statuses = (await requests).map(result => {
    assert.equal(result.status, 'fulfilled');
    return result.value;
  });
  assert.deepEqual([...statuses].sort(), [201, 409]);
  const winner = members[statuses.indexOf(201)].user_id;
  const saved = await db.query('SELECT owner, owner_user_id FROM sticker_claims');
  assert.deepEqual(saved.rows, [{ owner: winner, owner_user_id: winner }]);
});

test('an unrelated unique violation on the member reference is not a sticker conflict', async t => {
  const cookie = await login();
  await db.query('CREATE UNIQUE INDEX fixture_one_claim_per_member ON sticker_claims (owner_user_id)');
  t.after(() => db.query('DROP INDEX fixture_one_claim_per_member'));
  assert.equal(await claim(cookie), 201);
  const res = await fetch(`${base}/api/check-in`, { method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ code: codeB }) });
  const body = await res.text();
  assert.equal(res.status, 500);
  assert.ok(!body.includes(codeB) && !body.includes(options.gym));
  assert.deepEqual((await db.query('SELECT code = $1 AS matched FROM sticker_claims', [codeA])).rows, [{ matched: true }]);
});

test('only a valid session registers under its verified member and preserves the old owner', async () => {
  await db.query(`INSERT INTO sticker_claims (gym_id, registered_on, code, owner)
    SELECT id, '2026-11-25', $1, 'legacy-owner' FROM gyms WHERE slug = 'theclimb-seongsu'`, [codeB]);
  const cookie = await login();
  assert.equal(await claim('', codeA), 401);
  assert.equal(await claim(cookie + 'x'), 401);
  assert.equal(await claim(cookie + '; ' + cookie), 401);
  assert.equal(await claim('theme=dark; ' + cookie), 201);
  assert.equal(await claim(cookie, codeB), 409);
  const member = await db.query("SELECT user_id FROM auth_identities WHERE subject = 'member-a'");
  assert.deepEqual((await db.query('SELECT owner FROM sticker_claims ORDER BY code')).rows,
    [{ owner: member.rows[0].user_id }, { owner: 'legacy-owner' }]);
});

for (const reason of ['expired', 'revoked']) {
  test(reason + ' service sessions cannot register', async () => {
    const cookie = await login();
    if (reason === 'expired') now += ttl * 1000;
    else await db.query('UPDATE sessions SET revoked_at = $1', [new Date(now)]);
    assert.equal(await claim(cookie), 401);
    assert.equal((await db.query('SELECT owner FROM sticker_claims')).rowCount, 0);
  });
}

test('cancel and invalid callback do not issue sessions or create members; retry returns to the same gym', async () => {
  const cancel = await callback(true);
  assert.equal(cancel.headers.get('location'), page + '?error=access_denied');
  provider.setDefect('signature');
  let invalid: Response;
  try { invalid = await callback(); } finally { provider.setDefect(''); }
  assert.equal(invalid.status, 400);
  for (const res of [cancel, invalid]) assert.ok(!res.headers.getSetCookie().some(c => c.startsWith('__Host-checkin-session=')));
  assert.deepEqual((await db.query('SELECT (SELECT count(*)::int FROM sessions) AS sessions, (SELECT count(*)::int FROM users) AS users')).rows,
    [{ sessions: 0, users: 0 }]);
  await login();
});

async function secondServer(t: TestContext) {
  const pool = new pg.Pool(connection);
  t.after(async () => { if (!pool.ended) await pool.end(); });
  const app = await buildApi({ ...options, db: pool, login: { ...options.login, config: monitoredProvider() } });
  t.after(async () => { if (app.getHttpServer().listening) await app.close(); });
  await app.listen(0, '127.0.0.1');
  return { app, pool, url: await app.getUrl() };
}

for (const [name, from, done, cancelled] of [
  ['checkin', '', page + '/sticker', page], ['clips', '?next=clips', '/clips', '/clips'],
  ['home', '?next=home', '/', '/'],
  ['poster', '?next=poster', '/?entrance=poster', '/?entrance=poster'],
  ['onsite', '?next=onsite', '/?entrance=station', '/?entrance=station'],
]) {
  for (const cancel of [false, true]) {
    test(`B2c: ${name} ${cancel ? 'cancel' : 'success'} after the starting server shuts down`, async t => {
      const peer = await secondServer(t);
      const attempt = await begin(peer.url, cancel, from);
      await peer.app.close();
      await peer.pool.end();
      now += 299_999;
      attempt.path += from ? '&next=checkin' : '&next=clips';
      const res = await finish(base, attempt);
      assert.equal(res.status, 302);
      const error = cancelled.includes('?') ? '&error=access_denied' : '?error=access_denied';
      assert.equal(res.headers.get('location'), cancel ? cancelled + error : done);
      const cookie = res.headers.getSetCookie().find(c => c.startsWith('__Host-checkin-session='));
      assert.equal(Boolean(cookie), !cancel);
      const session = await fetch(base + '/api/session', { headers: { cookie: cookie?.split(';')[0] ?? '' } });
      assert.deepEqual([session.status, session.headers.get('x-sign-in'), session.headers.get('cache-control'), await session.text()],
        [cancel ? 401 : 204, cancel ? 'enabled' : null, 'no-store', '']);
      assert.equal((await finish(base, attempt)).status, 400);
      assert.deepEqual(pendingAtExchange, cancel ? [] : [0]);
      assert.equal((await db.query('SELECT FROM print_jobs')).rowCount, 0);
      assert.equal((await db.query('SELECT FROM sticker_issuances')).rowCount, 0);
    });
  }
}

test('B2c: mismatched or repeated inputs preserve the valid cross-server callback', async t => {
  const peer = await secondServer(t);
  const { path, cookie } = await begin(base);
  const state = required(new URL(path, base).searchParams.get('state'));
  for (const invalid of [
    { path: path.replace(state, 'other'), cookie }, { path: path + '&state=' + state, cookie }, { path, cookie: cookie + '; ' + cookie },
  ]) assert.equal((await finish(peer.url, invalid)).status, 400);
  assert.deepEqual(pendingAtExchange, []);
  assert.equal((await finish(peer.url, { path, cookie })).status, 302);
  assert.deepEqual(pendingAtExchange, [0]);
});

test('B2c: simultaneous callbacks commit one consumption before one exchange', async t => {
  const peer = await secondServer(t);
  const attempt = await begin(base);
  const pending = (await peer.pool.query('SELECT FROM login_attempts')).rowCount;
  const results = await Promise.all([finish(base, attempt), finish(peer.url, attempt)]);
  assert.deepEqual(results.map(res => res.status).sort(), [302, 400]);
  assert.deepEqual([pending, ...pendingAtExchange], [1, 0]);
  assert.deepEqual(diagnostics, [{ outcome: 'invalid', reason: 'transaction' }]);
  assert.equal((await db.query('SELECT FROM sessions')).rowCount, 1);
});

for (const action of ['availability', 'session', 'start', 'callback']) {
  test(`B2c: database failure blocks ${action} without disclosing details`, async t => {
    const peer = await secondServer(t);
    const attempt = await begin(peer.url);
    await peer.pool.end();
    const cookie = action === 'session' ? '__Host-checkin-session=fixture' : '';
    const res = action === 'callback' ? await finish(peer.url, attempt) :
      await fetch(peer.url + (action === 'start' ? route : '/api/session'), { redirect: 'manual', headers: { cookie } });
    assert.equal(res.status, 500);
    assert.deepEqual([res.headers.get('x-sign-in'), res.headers.get('location'), res.headers.getSetCookie(),
      res.headers.get('cache-control'), await res.text()], [null, null, [], 'no-store', '']);
    assert.deepEqual(pendingAtExchange, []);
    const reported = action === 'start' || action === 'callback';
    assert.deepEqual(diagnostics, reported ? [{ outcome: 'error', reason: 'unexpected' }] : []);
    assert.equal((await db.query('SELECT FROM sessions')).rowCount, 0);
    assert.equal((await finish(base, attempt)).status, 302);
  });
}

test('B2c: two servers share 256 slots and reject the oldest callback at five minutes', async t => {
  const peer = await secondServer(t);
  const oldest = await begin(base);
  now++;
  for (let i = 1; i < 256; i++) assert.equal((await peer.app.inject({ url: route })).statusCode, 302);
  now = issuedAt + 299_999;
  const check = async () => (await api.inject({ url: '/api/session' })).headers['x-sign-in'];
  assert.equal(await check(), 'disabled');
  assert.equal((await peer.app.inject({ url: route })).statusCode, 503);
  now++;
  assert.equal((await finish(peer.url, oldest)).status, 400);
  assert.deepEqual(pendingAtExchange, []);
  assert.equal(await check(), 'enabled');
  assert.equal((await peer.app.inject({ url: route })).statusCode, 302);
  assert.equal(await check(), 'disabled');
});

for (const [fault, outcome, reason] of [
  ['signature', 'invalid', 'validation'], ['server_error', 'unavailable', 'provider_error'],
  ['token', 'invalid', 'validation'], ['sub', 'invalid', 'validation'],
]) {
  test(`home login retries with a fresh attempt after ${fault}`, async () => {
    const attempt = await begin(base, fault === 'server_error', '?next=home');
    if (fault === 'server_error') attempt.path = attempt.path.replace('access_denied', fault);
    if (fault === 'token') attempt.path += '&token=unexpected';
    attempt.path += '&next=clips&error_description=private';
    if (fault === 'signature' || fault === 'sub') provider.setDefect(fault);
    let failed: Response;
    try { failed = await finish(base, attempt); } finally { provider.setDefect(''); }
    assert.equal(failed.status, 302);
    assert.equal(failed.headers.get('location'), '/?error=login_failed');
    assert.equal(failed.headers.get('cache-control'), 'no-store');
    assert.equal(await failed.text(), '');
    assert.deepEqual(failed.headers.getSetCookie(), ['__Host-checkin-login=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0']);
    assert.deepEqual(diagnostics, [{ outcome, reason }]);
    assert.equal((await finish(base, attempt)).status, 400);
    assert.equal((await db.query('SELECT FROM sessions')).rowCount, 0);
    assert.equal((await db.query('SELECT FROM users')).rowCount, 0);
    await login('?next=home', '/');
    assert.equal((await db.query('SELECT FROM print_jobs')).rowCount, 0);
  });
}

test('a home callback with the wrong browser or at five minutes cannot redirect or issue a session', async () => {
  const attempt = await begin(base, false, '?next=home');
  attempt.path += '&next=home';
  const wrong = await finish(base, { ...attempt, cookie: '' });
  now += 300_000;
  for (const res of [wrong, await finish(base, attempt)]) {
    assert.deepEqual([res.status, res.headers.get('location'), res.headers.getSetCookie()], [400, null, []]);
  }
  assert.deepEqual(pendingAtExchange, []);
  assert.equal((await db.query('SELECT FROM sessions')).rowCount, 0);
});

for (const [next, entrance] of [['poster', '/?entrance=poster'], ['onsite', '/?entrance=station']]) {
  test(`${next} authentication failure keeps only the destination for a fresh attempt`, async () => {
    const attempt = await begin(base, true, '?next=' + next);
    attempt.path = attempt.path.replace('access_denied', 'server_error') + '&next=clips&error_description=private';
    const failed = await finish(base, attempt);
    assert.equal(failed.status, 302);
    assert.equal(failed.headers.get('location'), entrance + '&error=login_failed');
    assert.equal(failed.headers.get('cache-control'), 'no-store');
    assert.deepEqual(failed.headers.getSetCookie(), ['__Host-checkin-login=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0']);
    assert.equal((await finish(base, attempt)).status, 400);
    assert.equal((await db.query('SELECT FROM sessions')).rowCount, 0);
    assert.equal(await check(await login('?next=' + next, entrance)), 204);
    assert.equal((await db.query('SELECT FROM print_jobs')).rowCount, 0);
    assert.equal((await db.query('SELECT FROM sticker_issuances')).rowCount, 0);
  });
}

test('a home callback with an unsupported stored destination stops before exchange', async t => {
  const attempt = await begin(base, false, '?next=home');
  // Simulate a newer database accepting a destination unknown to this server.
  const { rows } = await db.query(`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE conrelid = 'login_attempts'::regclass AND conname = 'login_attempts_destination_check'`);
  await db.query('ALTER TABLE login_attempts DROP CONSTRAINT login_attempts_destination_check');
  t.after(async () => {
    await db.query('DELETE FROM login_attempts');
    await db.query('ALTER TABLE login_attempts ADD CONSTRAINT login_attempts_destination_check ' + rows[0].definition);
  });
  await db.query("UPDATE login_attempts SET destination = 'constructor'");
  const res = await finish(base, attempt);
  assert.deepEqual([res.status, res.headers.get('location'), res.headers.getSetCookie().length], [400, null, 0]);
  assert.deepEqual(pendingAtExchange, []);
  assert.equal((await db.query('SELECT FROM sessions')).rowCount, 0);
});

test('retrying a canceled home login issues a device whose idle time session checks cannot extend', async () => {
  assert.equal((await callback(true, '?next=home')).headers.get('location'), '/?error=access_denied');
  provider.setEmailClaims({ email: 'member@example.invalid', email_verified: true });
  const res = await callback(false, '?next=home');
  assert.equal(res.headers.get('location'), '/');
  const [short, device] = pair(res);
  assert.ok(short && device);
  assert.equal(await check(short), 204);
  now += 45 * day - 1;
  assert.equal(await check(device), 204);
  assert.equal(await lastUse(), issuedAt);
  now++;
  assert.equal(await check(device), 401);
});

test('a login started from the library returns to /clips', async () => {
  await login('?next=clips', '/clips');
});

test('canceling a library login returns to /clips without a session and allows a retry', async () => {
  const cancel = await callback(true, '?next=clips');
  assert.equal(cancel.status, 302);
  assert.equal(cancel.headers.get('location'), '/clips?error=access_denied');
  assert.equal(cancel.headers.get('cache-control'), 'no-store');
  assert.ok(!cancel.headers.getSetCookie().some(c => c.startsWith('__Host-checkin-session=')));
  assert.equal((await db.query('SELECT user_id FROM sessions')).rowCount, 0);
  await login('?next=clips', '/clips');
});

test('a start that names any other destination is refused before a login attempt', async () => {
  for (const next of ['?next=https://evil.example', '?next=//evil.example', '?next=/admin', '?next=sticker', '?next=', '?next=clips&next=clips',
    '?next=home&next=clips', '?next=home&next=home', '?next=poster&next=poster', '?next=poster&next=home',
    '?next=onsite&next=onsite', '?next=onsite&next=poster', '?next=/poster', '?next=station', '?next=/', '?next=constructor']) {
    const res = await fetch(base + route + next, { redirect: 'manual' });
    assert.equal(await res.text(), '');
    assert.deepEqual([res.status, res.headers.get('location'), res.headers.getSetCookie(), res.headers.get('cache-control')],
      [400, null, [], 'no-store'], next);
  }
  assert.equal((await db.query('SELECT FROM login_attempts')).rowCount, 0);
});

test('the session check answers only 204 or 401, empty and uncached; a session lasts seven days', async () => {
  const cookie = await login();
  const session = (await db.query('SELECT expires_at, user_id FROM sessions')).rows[0];
  assert.equal(session.expires_at.getTime(), issuedAt + 604800 * 1000);
  const privateValues = [session.user_id, 'member-a', cookie.split('=')[1]];
  const answers = [];
  for (const [value, hours] of [['', 0], [cookie, 7 * 24 - 1], [cookie, 7 * 24]] as const) {
    now = issuedAt + hours * 3600 * 1000;
    const res = await fetch(`${base}/api/session`, { redirect: 'manual', headers: value ? { cookie: value } : {} });
    assert.deepEqual(res.headers.getSetCookie(), []);
    assert.equal(res.headers.get('x-sign-in'), res.status === 401 ? 'enabled' : null);
    for (const header of res.headers.values()) assert.ok(!privateValues.some(secret => header.includes(secret)));
    answers.push([res.status, await res.text(), res.headers.get('cache-control')]);
  }
  assert.deepEqual(answers, [[401, '', 'no-store'], [204, '', 'no-store'], [401, '', 'no-store']]);
});

test('only an unauthenticated GET session check carries sign-in availability', async () => {
  const cookie = await login();
  assert.equal((await api.inject({ url: '/api/session' })).headers['x-sign-in'], 'enabled');
  const responses = await Promise.all([
    api.inject({ url: '/api/session', headers: { cookie } }),
    api.inject({ method: 'HEAD', url: '/api/session' }),
    api.inject({ method: 'POST', url: '/api/check-in' }),
    api.inject({ url: route + '?next=unknown' }),
    api.inject({ url: route + '/callback' }),
  ]);
  for (const res of responses) assert.equal(res.headers['x-sign-in'], undefined, res.raw.req.method + ' ' + res.raw.req.url);
});

test('session checks share the 256-attempt Google limit and exact expiry without consuming a slot', async t => {
  const app = await buildApi(options);
  t.after(() => app.close());
  await app.init();
  const start = async () => {
    const response = await app.inject({ url: route + '?next=clips' });
    assert.equal(response.headers['x-sign-in'], undefined);
    return response.statusCode;
  };
  const availability = async () => {
    const res = await app.inject({ url: '/api/session' });
    assert.deepEqual([res.statusCode, res.body, res.headers['cache-control'], res.headers['set-cookie']], [401, '', 'no-store', undefined]);
    return res.headers['x-sign-in'];
  };
  assert.equal(await start(), 302);
  now += 1; // Only the oldest attempt expires at issuedAt + 300_000.
  for (let i = 1; i < 255; i++) assert.equal(await start(), 302);
  assert.equal(await availability(), 'enabled');
  assert.equal(await start(), 302);
  const full = await availability();
  now = issuedAt + 299_999;
  const beforeExpiry = [await availability(), await start()];
  now += 1;
  const atExpiry = [await availability(), await start(), await availability()];
  assert.deepEqual({ full, beforeExpiry, atExpiry }, {
    full: 'disabled', beforeExpiry: ['disabled', 503], atExpiry: ['enabled', 302, 'disabled'],
  });
  assert.deepEqual(diagnostics, [{ outcome: 'unavailable', reason: 'capacity' }]);
});

const stored = issuedAt - 86_400_000, expiresAt = stored + 604_800_000;
const memberA = async () => (await db.query("SELECT user_id FROM auth_identities WHERE subject = 'member-a'")).rows[0].user_id;
async function list(cookie = '', origin = base, forged?: string) {
  // fetch forbids GET bodies. Send a real one together with the URL and header forgeries.
  const body = forged ? JSON.stringify({ userId: forged, owner: forged }) : '';
  const res = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    const url = origin + '/api/clips' + (forged ? '?userId=' + forged : '');
    request(url, { headers: { cookie, 'x-user-id': forged ?? '', 'content-type': 'application/json',
      'content-length': Buffer.byteLength(body) } }, resolve).on('error', reject).end(body);
  });
  let text = '';
  for await (const chunk of res.setEncoding('utf8')) text += chunk;
  const result = res.statusCode === 200 ? JSON.parse(text) : text && 'unexpected body';
  return [res.statusCode, res.headers['cache-control'], res.headers['x-sign-in'], result];
}
const unauthorized = [401, 'no-store', undefined, ''];
const listed = (...clips: unknown[]) => [200, 'no-store', undefined, { clips }];

for (const reason of ['missing', 'invalid', 'duplicate', 'expired', 'revoked', 'generic']) {
  test('E4-1: no library access for ' + reason, async t => {
    const cookie = await login(), user = await memberA();
    let value = cookie, origin = base;
    if (reason === 'missing') value = '';
    if (reason === 'invalid') value += 'x';
    if (reason === 'duplicate') value += '; ' + cookie;
    if (reason === 'expired') now += ttl * 1000;
    if (reason === 'revoked') await db.query('UPDATE sessions SET revoked_at = now()');
    if (reason === 'generic') {
      const app = await buildRegistrationApi({ db, gym: options.gym, now: options.now, authenticate: async () => user });
      t.after(() => app.close());
      await app.listen(0, '127.0.0.1');
      origin = await app.getUrl();
    }
    assert.deepEqual(await list(value, origin, user), unauthorized);
  });
}

test('E4-2: only A sees one card before and after the original arrives, even when B names A', async () => {
  const a = await login('?next=clips', '/clips'), user = await memberA();
  provider.setSubject('member-b');
  const b = await login();
  const { clip, part, captured } = memberClips(db, user, stored);
  const card = { id: 'one', gym: options.gym, capturedAt: new Date(captured).toISOString() };
  await clip('one');
  await part('one', 'thumbnail', new Date(now));
  const both = async () => [await list(a), await list(b, base, user)];
  const before = await both();
  await part('one', 'original');
  await part('one', 'original', new Date(now));
  await part('one', 'thumbnail');
  assert.deepEqual([before, await both()], [
    [listed({ ...card, status: 'preparing' }), listed()],
    [listed({ ...card, status: 'ready', expiresAt }), listed()],
  ]);
});

test('C3-1: retries do not extend the first thumbnail hour and a late original restores the card', async () => {
  const cookie = await login();
  assert.equal(await claim(cookie), 201);
  const id = 'late', gym = options.gym, capturedAt = new Date(now);
  const card = { id, gym, capturedAt: capturedAt.toISOString() };
  const receive = (part: 'thumbnail' | 'original', at: number) => recordReceipt(options, id, part, {
    gym, sticker: codeA, key: `private/${part}`, capturedAt, storedAt: new Date(at),
  });
  const thumbnail = now + 7_200_000;
  now = thumbnail + 1000;
  await receive('thumbnail', thumbnail);
  now = thumbnail + 3_600_000 - 1;
  await receive('thumbnail', thumbnail);
  await receive('thumbnail', now);
  assert.deepEqual(await list(cookie), listed({ ...card, status: 'preparing' }));
  now++;
  const at = await list(cookie);
  now++;
  assert.deepEqual([at, await list(cookie)], [listed(), listed()]);
  const saved = await db.query(`SELECT stored_at, blocked_reason FROM clips JOIN clip_objects ON id = clip_id
    WHERE id = $1 AND part = 'thumbnail'`, [id]);
  assert.deepEqual(saved.rows, [{ stored_at: new Date(thumbnail), blocked_reason: null }]);

  const original = now + 60_000;
  now = original + 1000;
  await receive('original', original);
  const renewed = await login(); // Keep the session valid beyond the original's retention.
  const expiresAt = original + 604_800_000;
  const ready = listed({ ...card, status: 'ready', expiresAt });
  assert.deepEqual(await list(renewed), ready);
  now = expiresAt - 1;
  assert.deepEqual(await list(renewed), ready);
  now++;
  assert.deepEqual(await list(renewed), listed());
});

test('E4-2: no unowned, quarantined, reserved-only or original-only cards', async () => {
  const cookie = await login();
  const { clip, part } = memberClips(db, await memberA(), stored);
  for (const reason of ['unattributed', 'key_conflict'] as const) {
    await clip(reason, reason);
    await part(reason, 'thumbnail', new Date(now));
  }
  await clip('original');
  await part('original', 'original');
  await clip('reserved');
  await part('reserved', null);
  assert.deepEqual(await list(cookie), listed());
});

test('E4-2: invalid and future storage never expose a card, even as preparing', async () => {
  const cookie = await login();
  const { clip, part, captured } = memberClips(db, await memberA(), stored);
  await clip('unknown-time');
  await part('unknown-time', 'thumbnail', new Date(now));
  await db.query("UPDATE clips SET captured_at = '-infinity' WHERE id = 'unknown-time'");
  for (const role of ['original', 'thumbnail'] as const) {
    for (const time of ['-infinity', 'infinity', new Date(captured - 1), new Date(now + 1)]) {
      const id = role + time;
      await clip(id);
      if (role === 'original') await part(id, 'thumbnail', new Date(now));
      await part(id, role, time);
    }
  }
  assert.deepEqual(await list(cookie), listed());
});

test('E4-2: another connection enforces 168 hours from original storage to the millisecond', async t => {
  const cookie = await login();
  const { clip, part, captured } = memberClips(db, await memberA(), stored);
  await clip('edge');
  await part('edge', 'original');
  await part('edge', 'thumbnail', new Date(issuedAt));
  const peer = new pg.Pool({ host, database: 'postgres', port: 5432, user: 'fixture' });
  t.after(() => peer.end());
  const app = await buildApi({ ...options, db: peer });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const read = async (time: number) => { now = time; return list(cookie, await app.getUrl()); };
  const ready = { id: 'edge', gym: options.gym, capturedAt: new Date(captured).toISOString(), status: 'ready', expiresAt };
  assert.deepEqual([await read(expiresAt - 1), await read(expiresAt), await read(expiresAt + 1)], [listed(ready), listed(), listed()]);
});

test('E4-3: newest captures first, ties by id, only the allowed fields', async () => {
  const cookie = await login();
  const { clip, part, captured } = memberClips(db, await memberA(), stored);
  for (const id of ['a', 'z', 'b']) {
    await clip(id, null, id === 'a' ? captured - 1 : captured, otherGym);
    if (id === 'b') await part(id, 'original');
    await part(id, 'thumbnail', new Date(now));
  }
  const gym = otherGym, capturedAt = new Date(captured).toISOString();
  assert.deepEqual(await list(cookie), listed(
    { id: 'b', gym, capturedAt, status: 'ready', expiresAt },
    { id: 'z', gym, capturedAt, status: 'preparing' },
    { id: 'a', gym, capturedAt: new Date(captured - 1).toISOString(), status: 'preparing' }));
});

test('E4-3: a new account gets an empty list', async () => {
  assert.deepEqual(await list(await login()), listed());
});

for (const table of ['sessions', 'clips']) {
  test('E4-1: failure reading ' + table + ' is not an empty list', async () => {
    const cookie = await login();
    await db.query('ALTER TABLE ' + table + ' RENAME TO unavailable');
    try { assert.deepEqual(await list(cookie), [500, 'no-store', undefined, '']); }
    finally { await db.query('ALTER TABLE unavailable RENAME TO ' + table); }
  });
}

const logoutPath = '/api/session/logout';
const action = { origin: options.login.origin.origin, 'x-checkin-action': 'sign-out' };
const cleared = '__Host-checkin-session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0';
async function logout(cookie: string, server = base, extra: Record<string, string> = {}) {
  const res = await fetch(server + logoutPath, { method: 'POST', headers: { ...action, ...extra, cookie } });
  return [res.status, res.headers.get('cache-control'), await res.text(), res.headers.getSetCookie(),
    res.headers.get('x-sign-in'), res.headers.get('location')];
}
const clearedDevice = '__Host-checkin-device=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0';
const signedOut = [204, 'no-store', '', [cleared, clearedDevice], null, null];
const check = async (cookie: string) => (await fetch(`${base}/api/session`, { headers: { cookie } })).status;

test('C9a-1: Google logout ends only the cookie session and preserves claims and clips', async () => {
  const first = await login(), second = await login();
  provider.setSubject('member-b');
  const other = await login();
  assert.equal(await claim(first), 201);
  const { clip, part, captured } = memberClips(db, await memberA(), stored);
  await clip('one');
  await part('one', 'thumbnail', new Date(now));
  const before = await list(first);
  assert.deepEqual(before, listed({
    id: 'one', gym: options.gym, capturedAt: new Date(captured).toISOString(), status: 'preparing',
  }));
  const res = await fetch(`${base}${logoutPath}?sessionId=${hash(second)}`, {
    method: 'POST', headers: { ...action, cookie: `theme=dark; ${first}`, 'content-type': 'application/json',
      'x-session-id': hash(other) }, body: JSON.stringify({ sessionId: hash(other), userId: await memberA() }),
  });
  assert.deepEqual(await Promise.all([first, second, other].map(check)), [401, 204, 204]);
  assert.equal(res.status, 204);
  assert.equal(await claim(second), 409);
  assert.deepEqual(await list(second), before);
  assert.deepEqual(await list(other), listed());
  assert.deepEqual(diagnostics, []);
});

test('C9a-2: replay cannot check the session, list clips or register', async () => {
  const cookie = await login();
  await logout(cookie);
  assert.deepEqual([await check(cookie), await list(cookie), await claim(cookie)], [401, unauthorized, 401]);
});

test('C9a-2: concurrent servers and retries clear the cookie without changing the first revocation', async t => {
  const cookie = await login(), peer = await secondServer(t);
  const both = await Promise.all([logout(cookie), logout(cookie, peer.url)]);
  now++;
  assert.deepEqual([...both, await logout(cookie), await logout('')], Array(4).fill(signedOut));
  const revoked = await db.query('SELECT token_hash = $1 AS matched, revoked_at FROM sessions', [hash(cookie)]);
  assert.deepEqual(revoked.rows, [{ matched: true, revoked_at: new Date(issuedAt) }]);
});

test('C9a-1: logout at expiry is repeatable without rewriting an expired session', async () => {
  const cookie = await login();
  now += ttl * 1000;
  assert.deepEqual([await logout(cookie), await logout(cookie)], [signedOut, signedOut]);
  assert.deepEqual((await db.query('SELECT revoked_at FROM sessions')).rows, [{ revoked_at: null }]);
});

for (const reason of ['foreign origin', 'loopback origin', 'missing origin', 'cross-site', 'missing action',
  'wrong action', 'duplicate cookie', 'same cookie twice', 'bad JSON']) {
  test(`C9a-2: refuse ${reason} without clearing or revoking`, async () => {
    const cookie = await login(), second = await login();
    const headers: Record<string, string> = { ...action, cookie };
    if (reason === 'foreign origin') Object.assign(headers, { host: 'other.example', origin: 'https://other.example',
      'x-forwarded-host': 'other.example', 'x-forwarded-proto': 'https' });
    if (reason === 'loopback origin') Object.assign(headers, { host: new URL(base).host, origin: base });
    if (reason === 'missing origin') delete headers.origin;
    if (reason === 'cross-site') headers['sec-fetch-site'] = 'cross-site';
    if (reason === 'missing action') delete headers['x-checkin-action'];
    if (reason === 'wrong action') headers['x-checkin-action'] = 'sign-in';
    if (reason === 'duplicate cookie') headers.cookie += `; ${second}`;
    if (reason === 'same cookie twice') headers.cookie += `; ${cookie}`;
    if (reason === 'bad JSON') headers['content-type'] = 'application/json';
    const res = await api.inject({ method: 'POST', url: logoutPath, headers, payload: reason === 'bad JSON' ? '{' : undefined });
    const status = ['duplicate cookie', 'same cookie twice', 'bad JSON'].includes(reason) ? 400 : 403;
    assert.deepEqual([res.statusCode, res.headers['cache-control'], res.body, res.headers['set-cookie'],
      res.headers['access-control-allow-origin']], [status, 'no-store', '', undefined, undefined]);
    assert.deepEqual([await check(cookie), await check(second)], [204, 204]);
  });
}

test('C9a-2: database failure does not report success or clear the cookie', async t => {
  const cookie = await login(), peer = await secondServer(t);
  await peer.pool.end();
  assert.deepEqual(await logout(cookie, peer.url), [500, 'no-store', '', [], null, null]);
  assert.equal(await check(cookie), 204);
  assert.deepEqual(diagnostics, []);
});

const day = 86_400_000;
const deviceName = '__Host-checkin-device=';
function pair(res: Response) {
  const cookies = res.headers.getSetCookie().map(c => c.split(';')[0]);
  return [cookies.find(c => c.startsWith('__Host-checkin-session=')), cookies.find(c => c.startsWith(deviceName))];
}
async function verifiedLogin() {
  provider.setEmailClaims({ email: 'member@example.invalid', email_verified: true });
  return callback();
}

test('A3: overlapping logouts on two servers preserve the first revocation time', async t => {
  const [short, device] = pair(await verifiedLogin()), peer = await secondServer(t);
  const gate = await db.connect(), requests: ReturnType<typeof logout>[] = [];
  try {
    await gate.query('BEGIN');
    await gate.query('SELECT FROM sessions WHERE token_hash = $1 FOR UPDATE', [hash(short!)]);
    // The second logout can queue behind the first waiter instead of the gate itself.
    let first: number | undefined;
    for (const [server, offset] of [[base, 1000], [peer.url, 5000]] as const) {
      now = issuedAt + offset;
      requests.push(logout([short, device].join('; '), server));
      const deadline = Date.now() + 5000;
      for (;;) {
        const { rows } = await gate.query<{ pid: number }>(`SELECT DISTINCT pid FROM pg_locks WHERE NOT granted
          AND pg_blocking_pids(pid) && ARRAY[pg_backend_pid(), $1::int]`, [first]);
        if (rows.length === requests.length) { first ??= rows[0].pid; break; }
        assert.ok(Date.now() < deadline, 'each logout must wait for the same session row');
        await delay(10);
      }
    }
  } finally {
    await gate.query('ROLLBACK');
    gate.release();
    await Promise.allSettled(requests);
  }
  assert.deepEqual(await Promise.all(requests), [signedOut, signedOut]);
  const revoked = await db.query('SELECT revoked_at FROM sessions WHERE token_hash = $1', [hash(short!)]);
  assert.deepEqual(revoked.rows, [{ revoked_at: new Date(issuedAt + 1000) }]);
});

test('A3: only verified email grants a separate hash-only device credential', async () => {
  const res = await verifiedLogin(), [short, device] = pair(res);
  assert.ok(short && device && device.length > deviceName.length);
  const header = res.headers.getSetCookie().find(c => c.startsWith(deviceName))!;
  for (const attr of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=3888000']) assert.ok(header.split('; ').includes(attr));
  assert.notEqual(hash(short), hash(device));
  const saved = await db.query(`SELECT uuid_extract_version(id) AS version, credential_hash, authenticated_at, last_used_at
    FROM device_sessions d JOIN device_session_links l ON l.device_session_id = d.id WHERE token_hash = $1`, [hash(short)]);
  assert.deepEqual(saved.rows, [{ version: 7, credential_hash: hash(device), authenticated_at: new Date(now), last_used_at: new Date(now) }]);
});

test('A3: unverified login clears a previous device credential and never registers', async () => {
  provider.setEmailClaims({ email: 'member@example.invalid', email_verified: false });
  const response = await callback();
  assert.equal(pair(response)[1], deviceName);
  assert.ok(response.headers.getSetCookie().some(c => c.startsWith(deviceName) && c.includes('Max-Age=0')));
  assert.equal((await db.query('SELECT FROM sticker_claims')).rowCount, 0);
});

const lastUse = async () => +(await db.query('SELECT last_used_at FROM device_sessions')).rows[0].last_used_at;

for (const days of [45, 180]) {
  test(`A3: reject at exactly ${days} days even with a live short token`, async () => {
    const tokens = pair(await verifiedLogin()), cookie = tokens.join('; ');
    now += days * day - 1;
    if (days === 180) await db.query('UPDATE device_sessions SET last_used_at = $1', [new Date(now - day)]);
    await db.query('UPDATE sessions SET expires_at = $1', [new Date(now + day)]);
    assert.equal(await check(cookie), 204);
    now++;
    assert.deepEqual(await Promise.all([cookie, ...tokens].map(c => check(c!))), [401, 401, 401]);
    assert.equal(await claim(cookie, (await issue()).qrCode), 401);
  });
}

test('A3: revoked devices and unlinked short sessions cannot authenticate', async () => {
  const first = pair(await verifiedLogin()), second = pair(await verifiedLogin());
  await db.query('UPDATE device_sessions SET revoked_at = $1 WHERE credential_hash = $2', [new Date(now), hash(first[1]!)]);
  await db.query('DELETE FROM device_session_links WHERE token_hash = $1', [hash(second[0]!)]);
  assert.deepEqual(await Promise.all([...first, ...second].map(c => check(c!))), [401, 401, 401, 401]);
});

test('A3: duplicate device cookies cannot select a login for logout', async () => {
  const [short, device] = pair(await verifiedLogin());
  assert.equal((await logout([device, device].join('; ')))[0], 400);
  assert.equal(await check([short, device].join('; ')), 204);
});

test('A3: a device restores automatic lists after short expiry without extending idle time', async () => {
  const tokens = pair(await verifiedLogin()), cookie = tokens.join('; ');
  now += ttl * 1000 - 1;
  const before = await Promise.all([cookie, ...tokens].map(c => check(c!)));
  now++;
  const after = await Promise.all([cookie, ...tokens].map(c => check(c!)));
  assert.deepEqual([await list(tokens[1]), await lastUse()], [listed(), issuedAt]);
  assert.deepEqual([before, after, await claim(cookie, (await issue()).qrCode)], [[204, 204, 204], [204, 401, 204], 201]);
});

test('A3: registration keeps old cookies until first use and renews only the new short token', async () => {
  const tokens = pair(await verifiedLogin()), cookie = tokens.join('; ');
  now++;
  assert.equal(await check(cookie), 204);
  assert.equal(await lastUse(), issuedAt);
  const qr = await registerQR(cookie), next = pair(qr);
  assert.deepEqual([qr.status, await check(cookie), await lastUse()], [201, 204, now]);
  assert.equal(await check([tokens[0], next[1]].join('; ')), 401);
  now = issuedAt + ttl * 1000;
  assert.deepEqual(await Promise.all([tokens[0], next[0], next[0]].map(c => check(c!))), [401, 204, 204]);
  assert.equal(await check(cookie), 401);
  now++;
  assert.equal(await check(next[0]!), 401);
});

test('A3: reject mixed and duplicate credentials', async () => {
  const [short, device] = pair(await verifiedLogin()), [, other] = pair(await verifiedLogin());
  const cookies = [[short, device], [short], [device], [short, other], [short, device, device], [short, short]];
  assert.deepEqual(await Promise.all(cookies.map(cs => check(cs.join('; ')))), [204, 204, 204, 401, 401, 401]);
});

test('A3: device-only logout revokes the expired short session and keeps the peer active', async () => {
  const [short, device] = pair(await verifiedLogin());
  now++;
  const peer = pair(await verifiedLogin());
  now = issuedAt + ttl * 1000;
  assert.deepEqual(await logout(device!), signedOut);
  const revoked = await db.query('SELECT revoked_at FROM sessions WHERE token_hash = $1', [hash(short!)]);
  assert.deepEqual(revoked.rows, [{ revoked_at: new Date(now) }]);
  assert.deepEqual([await check(device!), await check(peer.join('; ')), await check(peer[1]!)], [401, 204, 204]);
});

function registerQR(cookie: string, code = codeA, origin = base, signal?: AbortSignal) {
  return fetch(origin + '/api/check-in', { method: 'POST', signal, headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ code }) });
}

async function watchClip(cookie: string) {
  const { clip, part } = memberClips(db, await memberA(), now);
  await clip('mine'); await part('mine', 'thumbnail'); await part('mine', 'original');
  return (use: string, method = 'GET', id = 'mine') => fetch(base + '/api/clips/media?id=' + id + '&use=' + use,
    { method, headers: { cookie, 'x-activity': 'playback' } });
}

test('A3B: list and second download before receipt of new cookies stay authorized', async () => {
  const cookie = pair(await verifiedLogin()).join('; '), media = await watchClip(cookie);
  now++;
  const first = await media('download');
  const [feed, second] = await Promise.all([list(cookie), media('download')]);
  assert.deepEqual([first.status, feed[0], second.status, await second.text()], [200, 200, 200, 'video']);
  assert.equal(await check(pair(first).join('; ')), 204);
});

async function waitForBlocked(gate: pg.PoolClient, count: number) {
  const deadline = Date.now() + 5000;
  while ((await gate.query('SELECT DISTINCT pid FROM pg_locks WHERE NOT granted')).rowCount !== count) {
    assert.ok(Date.now() < deadline, 'all requests must be blocked in the private cluster');
    await delay(10);
  }
}

async function overlap<T>(lock: string, start: () => Promise<T>[], blocked?: (requests: Promise<T>[], gate: pg.PoolClient) => Promise<void>) {
  const gate = await db.connect();
  try {
    await gate.query('BEGIN'); await gate.query(lock);
    const requests = start();
    await waitForBlocked(gate, requests.length);
    await blocked?.(requests, gate);
    await gate.query('COMMIT');
    return requests;
  } catch (error) {
    await gate.query('ROLLBACK');
    throw error;
  } finally {
    gate.release();
  }
}

const lockDevices = 'SELECT FROM device_sessions FOR UPDATE';
test('A3B: disconnect during renewal preserves the claim and allows another action', async () => {
  const cookie = pair(await verifiedLogin()).join('; '), controller = new AbortController();
  now++;
  await overlap(lockDevices, () => [registerQR(cookie, codeA, base, controller.signal)], async ([pending]) => {
    assert.equal((await db.query('SELECT FROM sticker_claims')).rowCount, 1);
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
  });
  await db.query(lockDevices);
  assert.deepEqual([await check(cookie), await claim(cookie, codeA)], [204, 409]);
  const retried = await registerQR(cookie, codeB);
  assert.deepEqual([retried.status, await check(pair(retried).join('; ')), await check(cookie)], [201, 204, 401]);
});

test('A3B: failed renewal changes neither a committed registration nor video bytes', async t => {
  const cookie = pair(await verifiedLogin()).join('; '), media = await watchClip(cookie);
  await db.query('ALTER TABLE device_sessions ADD CONSTRAINT stop_renewal CHECK (last_used_at = authenticated_at)');
  t.after(async () => { await db.query('ALTER TABLE device_sessions DROP CONSTRAINT stop_renewal'); });
  now++;
  const qr = await registerQR(cookie), video = await media('playback');
  assert.deepEqual([qr.status, video.status, await video.text(), await claim(cookie)], [201, 200, 'video', 409]);
  assert.deepEqual([qr.headers.getSetCookie(), video.headers.getSetCookie(), await lastUse()], [[], [], issuedAt]);
});

test('A3B: overlapping renewals on two servers return valid credentials for one rotation', async t => {
  const tokens = pair(await verifiedLogin()), cookie = tokens.join('; '), peer = await secondServer(t);
  const other = pair(await verifiedLogin()).join('; ');
  now++;
  const results = await Promise.all(await overlap(lockDevices, () => [registerQR(cookie), registerQR(cookie, codeB, peer.url)]));
  assert.deepEqual(results.map(r => r.status), [201, 201]);
  const issued = results.filter(r => r.headers.has('set-cookie')).map(r => pair(r).join('; '));
  assert.equal(issued.length, 2);
  assert.equal(new Set(issued).size, 1);
  assert.equal(await check(issued[0]), 204);
  assert.deepEqual(await Promise.all([cookie, ...tokens, other].map(c => check(c!))), [401, 401, 401, 204]);
});

test('A3C: only successful QR extends idle time after short expiry', async () => {
  const [short, device] = pair(await verifiedLogin());
  now += 45 * day - 1;
  assert.equal(await check(short!), 401);
  const code = (await issue()).qrCode, qr = await registerQR(device!, code), next = pair(qr).join('; ');
  assert.deepEqual([qr.status, await lastUse(), await check(device!), await check(next)], [201, now, 204, 204]);
  assert.equal(+(await db.query('SELECT authenticated_at FROM device_sessions')).rows[0].authenticated_at, issuedAt);
  now++;
  assert.deepEqual([await claim(next, code), await claim(next, 'bad'), await lastUse()], [409, 404, now - 1]);
  now += 45 * day - 1;
  assert.equal(await check(next), 401);
});

for (const use of ['playback', 'download']) {
  test(`A3C: ${use} renews but automatic and denied reads do not`, async () => {
    const cookie = pair(await verifiedLogin()).join('; '), media = await watchClip(cookie);
    now++;
    const reads = await Promise.all([media('thumbnail'), media(use, 'HEAD'), media(use, 'GET', 'absent')]);
    assert.deepEqual(reads.map(r => r.status), [200, 200, 404]);
    assert.deepEqual([reads.flatMap(r => r.headers.getSetCookie()), await lastUse()], [[], issuedAt]);
    const response = await media(use);
    assert.equal(await response.text(), 'video');
    assert.deepEqual([await lastUse(), await check(pair(response).join('; ')), await check(cookie)], [now, 204, 401]);
  });
}

for (const revoke of ['logout', 'device']) {
  test(`A3C: ${revoke} during registration prevents renewal and keeps peers`, async () => {
    const tokens = pair(await verifiedLogin()), cookie = tokens.join('; '), peer = pair(await verifiedLogin());
    now++;
    const [result] = await overlap('LOCK TABLE sticker_claims IN SHARE MODE', () => [registerQR(cookie)], async () => {
      if (revoke === 'logout') assert.deepEqual(await logout(cookie), signedOut);
      else await db.query('UPDATE device_sessions SET revoked_at = $1 WHERE credential_hash = $2', [new Date(now), hash(tokens[1]!)]);
    });
    const qr = await result;
    assert.deepEqual([qr.status, qr.headers.getSetCookie()], [201, []]);
    assert.deepEqual(await Promise.all([...tokens, ...peer].map(c => check(c!))), [401, 401, 204, 204]);
    assert.equal(await claim(tokens[1]!, codeC), 401);
  });
}

test('A3C: reject either candidate hash matching the current short token', async () => {
  const [short, device] = pair(await verifiedLogin());
  for (const values of [[hash(short!), 'a'.repeat(64)], ['a'.repeat(64), hash(short!)]]) {
    await db.query('UPDATE device_sessions SET pending_token_hash = $1, pending_credential_hash = $2, rotation_nonce = $3',
      [...values, 'b'.repeat(64)]);
    assert.equal(await check([short, device].join('; ')), 401);
  }
});

test('A3C: logout with pending cookies prevents confirmation and retry', async () => {
  const cookie = pair(await verifiedLogin()).join('; '), next = pair(await registerQR(cookie)).join('; ');
  assert.deepEqual(await logout(next), signedOut);
  assert.deepEqual([await check(next), await check(cookie)], [401, 401]);
});

test('A3C: expiry during renewal blocks video bytes and idle extension', async () => {
  const media = await watchClip(pair(await verifiedLogin()).join('; '));
  now += 7 * day - 1;
  const [pending] = await overlap(lockDevices, () => [media('playback')], async () => { now++; });
  const video = await pending;
  assert.deepEqual([video.status, await video.text(), video.headers.has('set-cookie'), await lastUse()], [404, '', false, issuedAt]);
});

test('A3C: logout queued behind first use revokes the confirmed cookies', async () => {
  const next = pair(await registerQR(pair(await verifiedLogin()).join('; '))), cookie = next.join('; ');
  let ended: ReturnType<typeof logout> | undefined;
  const [first] = await overlap(lockDevices, () => [check(cookie)], async (_, gate) => {
    ended = logout(cookie);
    await waitForBlocked(gate, 2);
  });
  await first;
  assert.deepEqual(await ended, signedOut);
  assert.deepEqual([await check(cookie), await check(next[1]!)], [401, 401]);
  assert.equal(+(await db.query('SELECT revoked_at FROM sessions')).rows[0].revoked_at, now);
});

test('A3C: late confirmation preserves the following rotation', async () => {
  const next = pair(await registerQR(pair(await verifiedLogin()).join('; '))), later = deviceName + 'later';
  const [first] = await overlap('SELECT FROM sessions FOR UPDATE; ' + lockDevices, () => [check(next.join('; '))], async (_, gate) => {
    // The other request confirms the same pair and saves a subsequent renewal before releasing the rows.
    await gate.query(`WITH rotated AS (UPDATE sessions SET token_hash = $1 RETURNING token_hash)
      UPDATE device_session_links SET token_hash = (SELECT token_hash FROM rotated)`, [hash(next[0]!)]);
    await gate.query(`UPDATE device_sessions SET credential_hash = pending_credential_hash,
      pending_credential_hash = $1, pending_token_hash = $2, rotation_nonce = $3`, [hash(later), 'a'.repeat(64), 'b'.repeat(64)]);
  });
  assert.deepEqual([await first, await check(later)], [204, 204]);
});

for (const days of [45, 180]) {
  test(`A3C: expiry at ${days} days while waiting for renewal preserves only the claim`, async () => {
    const [, device] = pair(await verifiedLogin());
    now += days * day - 1;
    if (days === 180) await db.query('UPDATE device_sessions SET last_used_at = $1', [new Date(now - day)]);
    const before = await lastUse(), code = (await issue()).qrCode;
    const [pending] = await overlap(lockDevices, () => [registerQR(device!, code)], async () => { now++; });
    const qr = await pending;
    assert.deepEqual([qr.status, qr.headers.has('set-cookie'), await lastUse(), await check(device!)], [201, false, before, 401]);
  });
}

const conflict = [409, 'no-store', '', [], null, null];
const bound = { 'x-checkin-action': 'sign-out-bound' };
async function context(cookie: string, server = base) {
  const res = await fetch(server + '/api/session', { headers: { ...bound, cookie } });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  return res.headers.get('x-logout-context');
}

test('A4: only opted-in authenticated checks return an opaque context stable across rotation', async t => {
  const cookie = pair(await verifiedLogin()).join('; '), server = await secondServer(t);
  const value = await context(cookie);
  assert.ok(value && /^[0-9a-f]{64}$/.test(value));
  assert.ok(!cookie.split('; ').some(c => hash(c) === value));
  assert.equal((await fetch(base + '/api/session', { headers: { cookie } })).headers.has('x-logout-context'), false);
  const next = pair(await registerQR(cookie)).join('; ');
  assert.ok(await context(next, server.url) === value);
  assert.deepEqual([await context(cookie), await context('')], [null, null]);
  assert.ok(await context(pair(await verifiedLogin()).join('; ')) !== value);
  assert.deepEqual(diagnostics, []);
});

test('A4: late logout with old cookies after confirmation ends only that device', async () => {
  const old = pair(await verifiedLogin()).join('; '), peer = pair(await verifiedLogin()).join('; ');
  const next = pair(await registerQR(old)).join('; ');
  assert.deepEqual([await check(next), await check(old)], [204, 401]);
  assert.deepEqual(await logout(old), conflict);
  assert.deepEqual([await check(next), await check(peer)], [204, 204]);
  assert.deepEqual(await logout(next), signedOut);
  assert.deepEqual([await check(next), await check(peer)], [401, 204]);
});

test('A4: logout queued behind confirmation retries once with original context and latest cookies', async t => {
  const old = pair(await verifiedLogin()).join('; '), peer = pair(await verifiedLogin()).join('; ');
  const headers = { ...bound, 'x-logout-context': (await context(old))! }, server = await secondServer(t);
  const next = pair(await registerQR(old)).join('; ');
  let ended: ReturnType<typeof logout> | undefined;
  const [first] = await overlap(lockDevices, () => [check(next)], async (_, gate) => {
    ended = logout(old, server.url, headers);
    await waitForBlocked(gate, 2);
  });
  assert.equal(await first, 204);
  assert.deepEqual(await ended, conflict);
  assert.deepEqual([await check(old), await check(next)], [401, 204]);
  assert.deepEqual(await logout(next, server.url, headers), signedOut);
  assert.deepEqual([await check(next), await check(peer)], [401, 204]);
});

test('A4: bound logout requires both proofs and cannot fall back to legacy logout', async () => {
  const original = pair(await verifiedLogin()).join('; '), value = (await context(original))!;
  const headers = { ...bound, 'x-logout-context': value }, refused = [403, 'no-store', '', [], null, null];
  assert.deepEqual(await logout(original, base, { 'x-logout-context': value }), refused);
  assert.deepEqual(await logout(original, base, bound), refused);
  assert.deepEqual(await logout('', base, headers), conflict);
  assert.equal(await check(original), 204);
});

for (const subject of ['member-a', 'member-b']) {
  test(`A4: stale retry protects a fresh login by ${subject}`, async () => {
    const original = pair(await verifiedLogin()).join('; ');
    const headers = { ...bound, 'x-logout-context': (await context(original))! };
    const rotated = pair(await registerQR(original)).join('; ');
    assert.equal(await check(rotated), 204);
    assert.deepEqual(await logout(original, base, headers), conflict);
    provider.setSubject(subject);
    const fresh = pair(await verifiedLogin()).join('; ');
    assert.deepEqual(await logout(fresh, base, headers), conflict);
    assert.deepEqual([await check(rotated), await check(fresh), await list(fresh)], [204, 204, listed()]);
    assert.deepEqual(diagnostics, []);
  });
}

test('A4: failed retry leaves the recovered device active and reports no success', async t => {
  const original = pair(await verifiedLogin()).join('; '), server = await secondServer(t);
  const headers = { ...bound, 'x-logout-context': (await context(original))! };
  const device = pair(await registerQR(original))[1]!;
  now += ttl * 1000;
  assert.deepEqual(await list(device), listed());
  assert.deepEqual(await logout(original, base, headers), conflict);
  await server.pool.end();
  assert.deepEqual(await logout(device, server.url, headers), [500, 'no-store', '', [], null, null]);
  assert.deepEqual(await list(device), listed());
  assert.deepEqual(await logout(device, base, headers), signedOut);
  assert.equal(await check(device), 401);
});

for (const first of ['logout', 'renewal']) {
  test(`A4: ${first} first ends one device and prevents pending replay`, async t => {
    const current = pair(await verifiedLogin()), peer = pair(await verifiedLogin()), server = await secondServer(t);
    now += ttl * 1000;
    const device = current[1]!, code = (await issue()).qrCode;
    assert.deepEqual(await list(device), listed());
    let ended: ReturnType<typeof logout> | undefined;
    const [registration] = await overlap(first === 'logout' ? 'LOCK TABLE sticker_claims IN SHARE MODE' : lockDevices,
      () => [registerQR(device, code)], async (_, gate) => {
        ended = logout(device, server.url);
        if (first === 'logout') await ended;
        else {
          await waitForBlocked(gate, 2);
          now++; // Renewal records the later use after logout has already started.
        }
      });
    const response = await registration, pending = pair(response);
    assert.deepEqual(await ended, signedOut);
    assert.deepEqual([response.status, response.headers.getSetCookie().length], [201, first === 'logout' ? 0 : 2]);
    const state = await db.query(`SELECT d.revoked_at, s.revoked_at AS ended,
      pending_token_hash IS NOT DISTINCT FROM $2 AND pending_credential_hash IS NOT DISTINCT FROM $3
        AND (rotation_nonce IS NULL) = ($2::text IS NULL) AS matched
      FROM device_sessions d JOIN device_session_links l ON d.id = l.device_session_id
      JOIN sessions s USING (token_hash) WHERE d.credential_hash = $1`, [hash(device), ...pending.map(c => c ? hash(c) : null)]);
    assert.deepEqual(state.rows, [{ revoked_at: new Date(now), ended: new Date(now), matched: true }]);
    for (const cookie of [...current, ...pending, pending.join('; ')]) if (cookie) assert.equal(await check(cookie), 401);
    assert.deepEqual([await list(device), await claim(device, code), await check(peer[1]!)], [unauthorized, 401, 204]);
  });
}

test('A4: mixed proofs cannot end another login and late replay preserves a switched account', async () => {
  const old = pair(await verifiedLogin()), cookie = old.join('; '), peer = pair(await verifiedLogin());
  const next = pair(await registerQR(cookie));
  for (const mix of [[old[0], peer[1]], [peer[0], next[1]], [old[0], next[1]], [old[0], deviceName + 'unknown']]) {
    assert.deepEqual(await logout(mix.join('; ')), conflict);
    assert.deepEqual([await check(cookie), await check(peer.join('; '))], [204, 204]);
  }
  assert.deepEqual(await logout(next.join('; ')), signedOut);
  provider.setSubject('member-b');
  const fresh = pair(await verifiedLogin());
  await logout(cookie);
  await logout([fresh[0], old[1]].join('; '));
  assert.deepEqual(await Promise.all([...old, ...next, ...fresh, ...peer].map(c => check(c!))), [401, 401, 401, 401, 204, 204, 204, 204]);
  assert.deepEqual(await list(fresh.join('; ')), listed());
  const revoked = await db.query('SELECT credential_hash = $1 AS matched FROM device_sessions WHERE revoked_at IS NOT NULL', [hash(old[1]!)]);
  assert.deepEqual(revoked.rows, [{ matched: true }]);
});

test('A4: failed device revocation rolls back logout without clearing either cookie', async t => {
  const cookie = pair(await verifiedLogin()).join('; '), next = pair(await registerQR(cookie)).join('; ');
  await db.query('ALTER TABLE device_sessions ADD CONSTRAINT stop_logout CHECK (revoked_at IS NULL)');
  t.after(async () => { await db.query('ALTER TABLE device_sessions DROP CONSTRAINT stop_logout'); });
  assert.deepEqual(await logout(cookie), [500, 'no-store', '', [], null, null]);
  assert.deepEqual([await check(cookie), await check(next)], [204, 204]);
});

for (const first of ['pending', 'current']) {
  test(`A4: legacy retry with pending cookies after ${first} logout clears both cookies without restoring access`, async () => {
    const current = pair(await verifiedLogin()), peer = pair(await verifiedLogin()), cookie = current.join('; ');
    const headers = { ...bound, 'x-logout-context': (await context(cookie))! };
    const pending = pair(await registerQR(cookie)), next = pending.join('; ');
    assert.deepEqual(await logout(first === 'pending' ? next : cookie), signedOut);
    for (const mix of [[pending[0], peer[1]], [peer[0], pending[1]], [current[0], pending[1]], [pending[0], current[1]]]) {
      assert.deepEqual(await logout(mix.join('; ')), conflict);
    }
    assert.deepEqual(await logout(next, base, headers), conflict);
    assert.deepEqual(await logout(next), signedOut);
    assert.deepEqual(await logout(cookie), signedOut);
    assert.deepEqual(await Promise.all([...current, ...pending].map(c => check(c!))), [401, 401, 401, 401]);
    assert.deepEqual([await list(next), await check(peer.join('; '))], [unauthorized, 204]);
  });
}

test('A4: overlapping legacy logouts with pending cookies on two servers both clear cookies', async t => {
  const cookie = pair(await verifiedLogin()).join('; '), server = await secondServer(t);
  const next = pair(await registerQR(cookie)).join('; ');
  const requests = await overlap(lockDevices, () => [logout(next), logout(next, server.url)]);
  assert.deepEqual(await Promise.all(requests), [signedOut, signedOut]);
  assert.deepEqual([await check(cookie), await check(next)], [401, 401]);
});

const member = async () => pair(await verifiedLogin()).join('; ');
const token = () => randomBytes(32).toString('hex');
const digest = (raw: string) => createHash('sha256').update(raw).digest('hex');
async function ledger(grants: number, issued: number, jobs: number, uses = jobs) {
  const result = await db.query(`SELECT (SELECT count(*)::int FROM tap_grants) AS grants,
    (SELECT count(*)::int FROM sticker_issuances) AS issued, (SELECT count(*)::int FROM print_jobs) AS jobs,
    (SELECT count(*)::int FROM print_grant_uses) AS uses`);
  assert.deepEqual(result.rows, [{ grants, issued, jobs, uses }]);
}
async function stationTrial(t: TestContext, windowMs: 15000 | 30000 = 15000,
  printer?: TrialPrinter & { stationId: string }, pool = db) {
  const station = printer?.stationId ?? 'entry';
  const contact = (raw: string, evidence: 'confirmed' | 'unconfirmed' | 'overlap' = 'confirmed') =>
    ({ tokenHash: digest(raw), station, gym: options.gym, touchedAt: ++now, evidence });
  const reports = new Map<string, ReturnType<typeof contact>>();
  const successes = new Map<string, number>();
  const verifiedEmails = new Map<string, string>();
  let report!: TrialReporter;
  const claimed = new Set<string>();
  const nfcTrial = {
    station, printer, windowMs, markers: ['0001'], dictionaryVersion: 'v1',
    simulation: printer && { verifiedEmails, connect(send: TrialReporter) { report = send; } },
    async readContact(key: string) { return reports.get(key); },
    wasClaimed: printer ? undefined : (jobId: string) => claimed.has(jobId),
    readPrint(jobId: string) {
      const completedAt = successes.get(jobId);
      if (completedAt) return { jobId, completedAt, status: 'printed' as const };
    },
  };
  const settings = { ...options, db: pool, nfcTrial };
  const app = await buildApi(settings);
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const url = `${await app.getUrl()}/api/nfc/issue`;
  function touch(evidence?: Parameters<typeof contact>[1]) {
    const raw = token();
    reports.set(digest(raw), contact(raw, evidence));
    return raw;
  }
  async function post(cookie: string, body: string, extra: Record<string, string> = {}) {
    const headers = { cookie, origin: options.login.origin.origin, 'x-checkin-action': 'issue', ...extra };
    const res = await fetch(url, { method: 'POST', headers, body });
    return [res.status, res.headers.get('cache-control'), await res.text()];
  }
  return { post, touch, reports, contact, url, successes, claimed, nfcTrial, verifiedEmails, report };
}
const empty = (status: number) => [status, 'no-store', ''];

async function trialPrinter() {
  const printer = { stationId: randomUUIDv7(), gymId: randomUUIDv7(), printerId: randomUUIDv7() };
  await db.query('TRUNCATE station_trial.gyms, station_trial.printers, station_trial.queue, station_trial.claims, station_trial.attempts');
  await db.query('INSERT INTO station_trial.gyms SELECT $1, id FROM gyms WHERE slug = $2', [printer.gymId, options.gym]);
  await db.query('INSERT INTO station_trial.printers VALUES ($1, $2)', [printer.printerId, printer.gymId]);
  return printer;
}

async function queuedTrial(t: TestContext, pool = db) {
  const secret = token(), printer = await trialPrinter();
  const { send } = await loopback(t, pool, () => [{ ...printer, tokenHash: digest(secret) }], secret);
  return { ...await stationTrial(t, 15000, printer, pool), receive: () => send('/trial/claim') };
}

const guidance = '/api/nfc/print-guidance?jobId=';
const markers = ['001101100111110100001010011101101000', '100000000010100011011001111000001001'];
async function memberQueue(t: TestContext, dictionaryVersion = 'trial-6x6', patterns = markers) {
  const secret = token(), printer = await trialPrinter();
  const trial = await stationTrial(t, 15000, printer);
  Object.assign(trial.nfcTrial, { dictionaryVersion, markers: patterns });
  const { server, report, line, disconnect } = stationQueue({ db, station: printer.stationId, printer,
    tokenHash: digest(secret), tls: trialTls, report: trial.report });
  const { send } = await listen(t, server, secret);
  async function enqueue(subject: string, markerBits = markers[0]) {
    const email = subject + '@example.invalid';
    provider.setSubject(subject);
    provider.setEmailClaims({ email, email_verified: true });
    const cookie = pair(await callback()).join('; ');
    const { rows: [user] } = await db.query('SELECT user_id FROM auth_identities WHERE subject = $1', [subject]);
    trial.verifiedEmails.set(user.user_id, email);
    const headers = { cookie, origin: options.login.origin.origin, 'x-checkin-action': 'issue' };
    const res = await fetch(trial.url, { method: 'POST', headers, body: trial.touch() });
    assert.equal(res.status, 201);
    const path = required(res.headers.get('location'));
    trial.verifiedEmails.clear();
    const read = async () => (await fetch(new URL(path, trial.url), { headers: { cookie } })).json();
    return { job: { jobId: path.slice(guidance.length), memberKey: subject, markerBits, dictionaryVersion }, read, email };
  }
  return { enqueue, send, report, line, disconnect, receive: () => send('/trial/claim') };
}

const candidate = (id: string) => 'candidate id=' + id + ' recorded=1 entered=1';

test('Station result: only complete matching lines finish both members in order', async t => {
  const { enqueue, receive, send, line } = await memberQueue(t);
  const a = await enqueue('member-a'), b = await enqueue('member-b', markers[1]);
  await line(candidate(a.job.jobId));
  for (const { job, read, email } of [a, b]) {
    assert.deepEqual(JSON.parse((await receive()).text), job);
    const result = candidate(job.jobId);
    assert.equal((await send('/trial/attempt/' + job.jobId)).status, 204);
    for (const bad of ['CHALKCUT_TAP', ' ' + result, result + '\r', result + '\n' + result,
      result.slice(0, -1), result.slice(-1), result.replace('entered=1', 'entered=0'), result.replaceAll('=1', '=0'),
      result.replace('recorded=1', 'recorded=2'), candidate(randomUUIDv7()),
      'unknown id=' + job.jobId + ' recorded=1 entered=0']) {
      await line(bad);
    }
    now += 19_999;
    assert.ok(isDeepStrictEqual(await read(), { status: 'pending' }));
    await line(result);
    assert.ok(isDeepStrictEqual(await read(), { status: 'printed', email }));
    await line(result);
    await line('unknown id=' + job.jobId + ' recorded=1 entered=1');
    assert.ok(isDeepStrictEqual(await read(), { status: 'printed', email }));
  }
  assert.equal((await receive()).status, 204);
  await ledger(2, 2, 2);
});

test('Station result: losing the attempt acknowledgement does not change the device verdict', async t => {
  const { enqueue, receive, line } = await memberQueue(t);
  const { job, read, email } = await enqueue('member-a');
  assert.equal((await receive()).status, 200);
  await line(candidate(job.jobId).replace('recorded=1', 'recorded=0'));
  assert.ok(isDeepStrictEqual(await read(), { status: 'printed', email }));
});

for (const [outcome, flags, status] of [
  ['not sent', 'recorded=0 entered=0', 'unsent'],
  ['not sent', 'recorded=1 entered=1', 'unsent'],
  ['unknown', 'recorded=0 entered=1', 'unknown'],
]) {
  test('Station result: ' + outcome + ' ' + flags + ' stays final', async t => {
    const { enqueue, receive, line } = await memberQueue(t);
    const { job, read } = await enqueue('member-a');
    assert.equal((await receive()).status, 200);
    await line(outcome + ' id=' + job.jobId + ' ' + flags);
    assert.deepEqual(await read(), { status });
    await line(candidate(job.jobId));
    assert.deepEqual(await read(), { status });
    assert.equal((await receive()).status, 204);
  });
}

for (const reason of ['poll at 20s', 'report at 20s', 'disconnect', 'next claim']) {
  test('Station result: close a missing result on ' + reason, async t => {
    const { enqueue, receive, line, disconnect } = await memberQueue(t);
    const a = await enqueue('member-a'), b = await enqueue('member-b', markers[1]);
    assert.equal((await receive()).status, 200);
    await line(candidate(b.job.jobId));
    if (reason === 'next claim') assert.equal((await receive()).status, 200);
    else if (reason === 'disconnect') await disconnect();
    else now += 20_000;
    if (reason === 'report at 20s') await line(candidate(a.job.jobId));
    assert.deepEqual(await a.read(), { status: 'unknown' });
    await line(candidate(a.job.jobId));
    assert.deepEqual(await a.read(), { status: 'unknown' });
    assert.ok(isDeepStrictEqual(await b.read(), { status: 'pending' }));
    if (reason !== 'next claim') assert.equal((await receive()).status, 200);
    await line(candidate(b.job.jobId));
    assert.ok(isDeepStrictEqual(await b.read(), { status: 'printed', email: b.email }));
    assert.equal((await receive()).status, 204);
    await ledger(2, 2, 2);
  });
}

test('Station result: a rejected label cannot receive a candidate', async t => {
  const { enqueue, receive, line } = await memberQueue(t, 'v1');
  const { job, read } = await enqueue('member-a');
  assert.equal((await receive()).status, 403);
  await line(candidate(job.jobId));
  assert.deepEqual(await read(), { status: 'unknown' });
});

test('Station result: disconnect during the claim check prevents late completion', async t => {
  const { enqueue, receive, line, disconnect } = await memberQueue(t);
  const { job, read } = await enqueue('member-a');
  assert.equal((await receive()).status, 200);
  const checking = line(candidate(job.jobId));
  disconnect();
  await checking;
  assert.ok(isDeepStrictEqual(await read(), { status: 'unknown' }));
});

test('Station result: a changed station binding cannot finish the job', async t => {
  const { enqueue, receive, line } = await memberQueue(t);
  const { job, read } = await enqueue('member-a');
  assert.equal((await receive()).status, 200);
  await db.query('UPDATE station_trial.claims SET station_id = uuidv7()');
  await line(candidate(job.jobId));
  assert.ok(isDeepStrictEqual(await read(), { status: 'pending' }));
  now += 20_000;
  assert.deepEqual(await read(), { status: 'unknown' });
});

test('Station result: disconnect while claiming rejects the delayed label and its verdict', async t => {
  const { enqueue, receive, line, disconnect } = await memberQueue(t);
  const a = await enqueue('member-a'), b = await enqueue('member-b', markers[1]);
  const [pending] = await overlap('LOCK TABLE station_trial.claims IN SHARE MODE',
    () => [receive()], async () => { disconnect(); });
  const response = await pending;
  const before = await a.read();
  await line(candidate(a.job.jobId));
  const after = await a.read();
  assert.deepEqual(before, { status: 'unknown' });
  assert.ok(isDeepStrictEqual(after, { status: 'unknown' }));
  assert.deepEqual([response.status, response.text.length], [403, 0]);
  assert.deepEqual(JSON.parse((await receive()).text), b.job);
  await line(candidate(b.job.jobId));
  assert.ok(isDeepStrictEqual(await b.read(), { status: 'printed', email: b.email }));
  assert.equal((await receive()).status, 204);
});

test('Member queue: only the bound station receives both member labels in issue order', async t => {
  const { enqueue, send, receive } = await memberQueue(t);
  assert.equal((await receive()).status, 204);
  const a = await enqueue('member-a'), b = await enqueue('member-b', markers[1]);
  assert.equal((await send('/trial/claim', { headers: { authorization: 'Bearer ' + token() } })).status, 403);
  for (const { job } of [a, b]) {
    const res = await receive();
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.text), job);
  }
  assert.equal((await receive()).status, 204);
});

test('Member queue: one claim and one attempt stay pending until the matching device result', async t => {
  const { enqueue, send, receive, report } = await memberQueue(t);
  const { job, read, email } = await enqueue('member-b');
  const claims = await Promise.all([receive(), receive()]);
  assert.deepEqual(claims.map(r => r.status).sort(), [200, 204]);
  const attempt = '/trial/attempt/' + job.jobId;
  assert.equal((await send(attempt, { headers: {} })).status, 403);
  assert.equal((await send(attempt)).status, 204);
  assert.equal((await send(attempt)).status, 403);
  assert.equal((await receive()).status, 204);
  assert.deepEqual(await read(), { status: 'pending' });
  await report(job.jobId, 'start');
  now += 3;
  await report(job.jobId, clean(randomUUIDv7()));
  assert.deepEqual(await read(), { status: 'pending' });
  await report(job.jobId, clean(job.jobId));
  assert.ok(isDeepStrictEqual(await read(), { status: 'printed', email }));
  assert.deepEqual(JSON.parse(claims.find(r => r.status === 200)!.text), job);
});

for (const [name, subject, version, patterns] of [
  ['unknown member', 'member-c', 'trial-6x6', markers],
  ['wrong dictionary', 'member-a', 'v1', markers],
  ['short pattern', 'member-b', 'trial-6x6', ['0001']],
] as const) {
  test('Member queue: refuse without retransmission for ' + name, async t => {
    const { enqueue, receive } = await memberQueue(t, version, [...patterns]);
    await enqueue(subject);
    const res = await receive();
    assert.deepEqual([res.status, res.text.length], [403, 0]);
    assert.equal((await receive()).status, 204);
  });
}

async function guidanceTrial(t: TestContext) {
  const trial = await queuedTrial(t), cookie = await member();
  trial.verifiedEmails.set(await memberA(), 'member@example.invalid');
  async function issueJob(session = cookie, expected = 201, body = trial.touch()) {
    const headers = { cookie: session, origin: options.login.origin.origin, 'x-checkin-action': 'issue' };
    const res = await fetch(trial.url, { method: 'POST', headers, body });
    assert.deepEqual([res.status, res.headers.get('cache-control'), await res.text()], empty(expected));
    return res.headers.get('location');
  }
  async function get(location: string, session = cookie) {
    const res = await fetch(new URL(location, trial.url), { headers: { cookie: session } });
    assert.equal(res.headers.has('set-cookie'), false);
    return [res.status, res.headers.get('cache-control'), await res.text()];
  }
  return { ...trial, issueJob, cookie, get };
}

test('Trial guidance: only a committed job returns its own relative location', async t => {
  const { issueJob, receive, cookie, touch } = await guidanceTrial(t);
  for (const expected of [1, 2]) {
    const location = await issueJob();
    const fresh = touch();
    assert.equal(await issueJob(cookie, 200, fresh), location);
    assert.equal(await issueJob(cookie, 409, fresh), null);
    assert.equal(location, guidance + JSON.parse((await receive()).text).jobId);
    await ledger(expected * 2, 1, expected);
  }
});

test('Trial guidance: a pending retap keeps the original email binding', async t => {
  const { issueJob, verifiedEmails, receive, report, get } = await guidanceTrial(t);
  const path = required(await issueJob());
  verifiedEmails.clear();
  assert.equal(await issueJob(undefined, 200), path);
  const job = JSON.parse((await receive()).text).jobId;
  await report(job, 'start');
  now += 3;
  await report(job, clean(job));
  assert.deepEqual(await get(path), [200, 'no-store', JSON.stringify({ status: 'printed', email: 'member@example.invalid' })]);
  await ledger(2, 1, 1);
});

test('Trial guidance: only the current owner can poll without renewal or disclosure', async t => {
  const { issueJob, get, receive } = await guidanceTrial(t), path = required(await issueJob());
  assert.equal((await fetch(base + path)).status, 404);
  assert.deepEqual(await get(path), visible('pending'));
  await receive();
  now += 20000;
  assert.deepEqual(await get(path), visible('pending'));
  assert.equal(await lastUse(), issuedAt);
  assert.deepEqual(await get(path, ''), empty(401));
  assert.deepEqual(await get(path + '&userId=other'), empty(400));
  provider.setSubject('member-b');
  assert.deepEqual(await get(path, await member()), empty(404));
  now += day;
  assert.deepEqual(await get(path), empty(404));
  await ledger(1, 1, 1);
});

test('Trial guidance: only the assigned claim accepts unsent and keeps the first decision', async t => {
  const { issueJob, receive, get, report, nfcTrial } = await guidanceTrial(t);
  const path = required(await issueJob()), job = path.slice(guidance.length);
  await report(job, 'unsent');
  await receive();
  assert.deepEqual(await get(path), visible('pending'));
  await db.query('UPDATE station_trial.claims SET station_id = uuidv7()');
  await report(job, 'unsent');
  assert.deepEqual(await get(path), visible('pending'));
  await db.query('UPDATE station_trial.claims SET station_id = $1', [nfcTrial.station]);
  await report(job, 'unsent');
  await report(job, 'start');
  await report(job, 'unknown');
  assert.deepEqual(await get(path), visible('unsent'));
  assert.equal((await receive()).status, 204);
  await ledger(1, 1, 1);
});

const clean = (hvJobId: string) => ({ hvJobId, hvAt: now - 2, queriedAt: now - 1, errors: false, remaining: 0 });

test('Trial guidance: a reported unknown cannot become printed or release another job', async t => {
  const { issueJob, receive, get, report } = await guidanceTrial(t), path = required(await issueJob());
  const job = JSON.parse((await receive()).text).jobId;
  await report(job, 'start');
  await report(job, 'unsent');
  await report(job, 'unknown');
  const next = required(await issueJob());
  now += 3;
  await report(job, clean(job));
  assert.deepEqual(await get(path), visible('unknown'));
  assert.deepEqual(await get(next), visible('pending'));
  await ledger(2, 1, 2);
});

test('Trial guidance: only matching HV then a fresh clean HS before ten seconds can complete', async t => {
  const { issueJob, receive, get, report, nfcTrial } = await guidanceTrial(t), path = required(await issueJob());
  const job = JSON.parse((await receive()).text).jobId;
  provider.setSubject('member-b');
  const peer = await member();
  nfcTrial.markers.push('1110');
  const other = required(await issueJob(peer)), otherJob = JSON.parse((await receive()).text).jobId;
  await report(job, clean(job));
  assert.deepEqual(await get(path), visible('pending'));
  const start = now;
  await report(job, 'start');
  await report(otherJob, 'start');
  now += 9999;
  for (const invalid of [{ hvJobId: otherJob }, { hvAt: start }, { queriedAt: now - 2 }, { queriedAt: now + 1 },
    { errors: true }, { remaining: 1 }]) {
    await report(job, { ...clean(job), ...invalid });
    assert.deepEqual(await get(path), visible('pending'));
  }
  await report(job, clean(job));
  await report(job, 'unknown');
  assert.deepEqual(await get(statusPath + '?jobId=' + job), visible('printed'));
  assert.deepEqual(await get(path, peer), empty(404));
  assert.deepEqual(await get(other, peer), visible('pending'));
  await ledger(2, 2, 2);
});

test('Trial guidance: timeout at ten seconds is final even without polling or after a duplicate start', async t => {
  const { issueJob, receive, get, report } = await guidanceTrial(t);
  for (const poll of [false, true]) {
    const path = required(await issueJob()), job = JSON.parse((await receive()).text).jobId;
    await report(job, 'start');
    now += 9999;
    await report(job, 'start');
    assert.deepEqual(await get(path), visible('pending'));
    now++;
    if (poll) assert.deepEqual(await get(path), visible('unknown'));
    await report(job, clean(job));
    assert.deepEqual(await get(path), visible('unknown'));
  }
  await ledger(2, 1, 2);
  assert.equal((await receive()).status, 204);
});

test('Trial guidance: completed jobs show only the owner’s synthetic email captured at issue', async t => {
  const { issueJob, receive, get, report, verifiedEmails } = await guidanceTrial(t);
  for (const email of ['member@example.invalid', 'other@example.invalid']) {
    verifiedEmails.set(await memberA(), email);
    const path = required(await issueJob()), job = JSON.parse((await receive()).text).jobId;
    verifiedEmails.clear();
    await report(job, 'start');
    now += 3;
    await report(job, clean(job));
    const expected = [200, 'no-store', JSON.stringify({ status: 'printed', email })];
    assert.ok(isDeepStrictEqual(await get(path), expected));
    assert.deepEqual(await get(statusPath + '?jobId=' + job), visible('printed'));
  }
  assert.deepEqual(diagnostics, []);
});

test('Trial guidance: completion without a synthetic verified address fails closed', async t => {
  const { issueJob, receive, get, report, verifiedEmails } = await guidanceTrial(t);
  verifiedEmails.set(await memberA(), 'wrong@example.test');
  const path = required(await issueJob()), job = JSON.parse((await receive()).text).jobId;
  await report(job, 'start');
  now += 3;
  await report(job, clean(job));
  assert.deepEqual(await get(path), empty(500));
});

test('Trial guidance: preserves a claim and start before COMMIT returns to the issuer', async t => {
  const { issueJob, receive, report, get } = await guidanceTrial(t), query = pg.Client.prototype.query;
  t.mock.method(pg.Client.prototype, 'query', function (this: pg.Client, sql: string, ...args: unknown[]) {
    const result = Reflect.apply(query, this, [sql, ...args]);
    if (sql !== 'COMMIT') return result;
    return Promise.resolve(result).then(async committed => {
      await report(JSON.parse((await receive()).text).jobId, 'start');
      return committed;
    });
  });
  const path = required(await issueJob());
  now += 10000;
  assert.deepEqual(await get(path), visible('unknown'));
});

test('Trial guidance: a failed email binding rolls back the queued job', async t => {
  const { issueJob, verifiedEmails } = await guidanceTrial(t);
  t.mock.method(verifiedEmails, 'get', () => { throw Error('unavailable'); });
  assert.equal(await issueJob(undefined, 500), null);
  await ledger(0, 0, 0);
});

test('Trial queue: one verified tap delivers one job to the registered printer', async t => {
  const { post, touch, receive, url } = await queuedTrial(t), cookie = await member(), raw = touch();
  assert.deepEqual(await post(cookie, raw), empty(201));
  assert.deepEqual(await post(cookie, raw), empty(409));
  await ledger(1, 1, 1);
  const jobId = (await db.query('SELECT id FROM print_jobs')).rows[0].id;
  const job = await receive();
  assert.equal(job.status, 200);
  assert.deepEqual(JSON.parse(job.text), { jobId, markerBits: '0001', dictionaryVersion: 'v1' });
  const status = await fetch(new URL(statusPath + '?jobId=' + jobId, url), { headers: { cookie } });
  assert.deepEqual(await status.json(), { status: 'pending' });
  assert.equal((await receive()).status, 204);
});

test('Trial queue: one connection handles pending taps and same-marker reprints after a claim', async t => {
  const pool = new pg.Pool({ ...connection, max: 1, connectionTimeoutMillis: 2000 });
  t.after(() => pool.end());
  const { post, touch, receive, nfcTrial } = await queuedTrial(t, pool), cookie = await member();
  assert.deepEqual(await post(cookie, touch()), empty(201));
  const pending = touch();
  assert.deepEqual(await post(cookie, pending), empty(200));
  const original = JSON.parse((await receive()).text);
  assert.deepEqual(await post(cookie, pending), empty(409));
  nfcTrial.markers.length = 0;
  assert.deepEqual(await post(cookie, touch()), empty(201));
  assert.deepEqual(await post(cookie, touch()), empty(200));
  await ledger(4, 1, 2);
  const reprint = JSON.parse((await receive()).text);
  assert.notEqual(reprint.jobId, original.jobId);
  assert.deepEqual(reprint, { ...original, jobId: reprint.jobId });
  assert.equal((await receive()).status, 204);
});

test('Trial queue: a mismatched gym rolls back both issuance and queue entry', async t => {
  const { post, touch } = await queuedTrial(t), cookie = await member();
  await db.query('UPDATE station_trial.gyms SET ledger_id = ledger_id + 1');
  assert.deepEqual(await post(cookie, touch()), empty(500));
  await ledger(0, 0, 0);
  assert.equal((await db.query('SELECT FROM station_trial.queue')).rowCount, 0);
});

test('Trial queue: a claim outside the assigned printer does not release a pending job', async t => {
  const { post, touch, receive } = await queuedTrial(t), cookie = await member();
  assert.deepEqual(await post(cookie, touch()), empty(201));
  assert.equal((await receive()).status, 200);
  await db.query('UPDATE station_trial.claims SET printer_id = uuidv7()');
  assert.deepEqual(await post(cookie, touch()), empty(200));
  await ledger(2, 1, 1);
});

test('Trial queue: concurrent members take distinct positions and keep one pending job each', async t => {
  const { post, touch, receive, nfcTrial } = await queuedTrial(t), first = await member();
  provider.setSubject('member-b');
  const second = await member();
  nfcTrial.markers.push('1110');
  for (const cookie of [first, second]) assert.deepEqual(await post(cookie, touch()), empty(201));
  const originals = [JSON.parse((await receive()).text), JSON.parse((await receive()).text)];
  const requests = await overlap('LOCK TABLE station_trial.queue IN SHARE MODE',
    () => [post(first, touch()), post(second, touch()), post(first, touch()), post(second, touch())]);
  const results = await Promise.all(requests);
  for (const i of [0, 1]) assert.deepEqual([results[i], results[i + 2]].sort(), [empty(200), empty(201)]);
  await ledger(6, 2, 4);
  const reprints = [JSON.parse((await receive()).text), JSON.parse((await receive()).text)];
  assert.deepEqual(reprints.map(job => job.markerBits).sort(), originals.map(job => job.markerBits).sort());
  assert.deepEqual(reprints.map(job => job.jobId),
    (await db.query('SELECT job_id FROM station_trial.queue ORDER BY position OFFSET 2')).rows.map(row => row.job_id));
  assert.equal((await receive()).status, 204);
});

test('L2H: twenty requests bind one job to the winning verified member', async t => {
  const { post, touch } = await stationTrial(t), first = await member();
  provider.setSubject('member-b');
  const cookies = [first, await member()], raw = touch();
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => post(cookies[i % 2], raw)));
  const winner = results.findIndex(([code]) => code === 201);
  assert.equal(results.filter(([code]) => code === 201).length, 1);
  for (const [i, result] of results.entries()) assert.deepEqual(result, empty(i === winner ? 201 : 409));
  await ledger(1, 1, 1);
  const saved = await db.query(`SELECT subject, slug, marker_bits, dictionary_version, uuid_extract_version(j.id) AS v
    FROM sticker_issuances i JOIN auth_identities a USING (user_id) JOIN gyms g ON g.id = i.gym_id
    JOIN print_jobs j ON j.issuance_id = i.id JOIN tap_grants t ON t.id = i.tap_grant_id WHERE t.token_hash = $1`, [digest(raw)]);
  assert.deepEqual(saved.rows, [{ subject: winner % 2 ? 'member-b' : 'member-a', slug: options.gym,
    marker_bits: '0001', dictionary_version: 'v1', v: 7 }]);
});

test('L2H: only a direct same-origin action can issue, with no client assertions', async t => {
  const { post, touch, url } = await stationTrial(t), raw = touch(), cookie = await member();
  assert.equal((await fetch(url, { headers: { cookie } })).status, 404);
  assert.equal((await fetch(`${base}/api/nfc/issue`, { method: 'POST', body: raw })).status, 404);
  const unsafe: Record<string, string>[] = [{ purpose: 'preview' }, { 'sec-purpose': 'prefetch;prerender' }, { origin: 'https://elsewhere.invalid' },
    { 'sec-fetch-site': 'cross-site' }, { 'x-checkin-action': '' }];
  for (const headers of unsafe) {
    assert.deepEqual(await post(cookie, raw, headers), empty(403));
  }
  const forged = JSON.stringify({ token: raw, userId: 'other', evidence: 'confirmed', status: 'printed' });
  assert.deepEqual(await post(cookie, forged, { 'content-type': 'application/json' }), empty(400));
  await ledger(0, 0, 0);
  assert.deepEqual(await post(cookie, raw), empty(201));
});

test('L2H: anonymous and unverified taps stay closed after cancellation, failure and login', async t => {
  const { post, touch, reports, contact } = await stationTrial(t);
  const first = token(), late = contact(first), second = touch();
  assert.deepEqual(await post('', first), empty(401));
  reports.set(digest(first), late);
  assert.equal((await callback(true)).headers.get('location'), `${page}?error=access_denied`);
  provider.setDefect('signature');
  try { assert.equal((await callback()).status, 400); } finally { provider.setDefect(''); }
  assert.deepEqual(await post(await login(), second), empty(401));
  const cookie = await member();
  for (const raw of [first, second]) assert.deepEqual(await post(cookie, raw), empty(409));
  await ledger(0, 0, 0);
  assert.deepEqual(await post(cookie, touch()), empty(201));
});

for (const ms of [15000, 30000] as const) test(`L2H: only matched final evidence younger than ${ms} ms`, async t => {
  const { post, touch, reports, contact } = await stationTrial(t, ms), cookie = await member();
  for (const raw of [token(), touch('overlap'), touch('unconfirmed')]) assert.deepEqual(await post(cookie, raw), empty(409));
  for (const patch of [{ station: 'other' }, { gym: otherGym }, { tokenHash: digest(token()) }]) {
    const raw = token();
    reports.set(digest(raw), { ...contact(raw), ...patch });
    assert.deepEqual(await post(cookie, raw), empty(409));
  }
  const expired = touch();
  now += ms;
  assert.deepEqual(await post(cookie, expired), empty(409));
  await ledger(0, 0, 0);
  const live = touch();
  now += ms - 1;
  assert.deepEqual(await post(cookie, live), empty(201));
});

test('L2H: a delayed report rechecks logout', async t => {
  const { post, touch, nfcTrial, reports } = await stationTrial(t), cookie = await member();
  const raw = touch();
  nfcTrial.readContact = async key => { await logout(cookie); return reports.get(key); };
  assert.deepEqual(await post(cookie, raw), empty(401));
  nfcTrial.readContact = async key => reports.get(key);
  assert.deepEqual(await post(await member(), raw), empty(409));
  await ledger(0, 0, 0);
});

test('L2H: a delayed report uses the Seoul processing day', async t => {
  const { post, touch, nfcTrial, reports } = await stationTrial(t), fresh = await member();
  now = Date.parse('2026-11-25T14:59:58Z');
  nfcTrial.readContact = async key => { now += 3000; return reports.get(key); };
  assert.deepEqual(await post(fresh, touch()), empty(201));
  assert.deepEqual((await db.query('SELECT issued_on::text, issued_at FROM sticker_issuances')).rows,
    [{ issued_on: '2026-11-26', issued_at: new Date(now) }]);
});

test('L2H: a fresh tap after a claim reprints without confirmation or candidates', async t => {
  const { post, touch, nfcTrial, claimed } = await stationTrial(t), cookie = await member();
  const first = touch();
  assert.deepEqual(await post(cookie, first), empty(201));
  const { rows: [original] } = await db.query('SELECT id, issuance_id FROM print_jobs');
  nfcTrial.markers.length = 0;
  const pending = touch();
  assert.deepEqual(await post(cookie, pending), empty(409));
  await ledger(2, 1, 1);
  claimed.add(original.id);
  for (const raw of [pending, first]) assert.deepEqual(await post(cookie, raw), empty(409));
  const fresh = touch();
  assert.deepEqual(await post(cookie, fresh), empty(201));
  for (const raw of [fresh, touch()]) assert.deepEqual(await post(cookie, raw), empty(409));
  await ledger(4, 1, 2);
  const jobs = await db.query(`SELECT issuance_id, marker_bits, uuid_extract_version(j.id) AS v FROM print_jobs j
    JOIN sticker_issuances i ON i.id = j.issuance_id JOIN tap_grants g ON g.id = j.reprint_grant_id WHERE g.token_hash = $1`, [digest(fresh)]);
  assert.deepEqual(jobs.rows, [{ issuance_id: original.issuance_id, marker_bits: '0001', v: 7 }]);
});

test('L2H: rollback closes the old address and only a fresh tap retries once', async t => {
  const { post, touch } = await stationTrial(t), cookie = await member(), raw = touch();
  await db.query('ALTER TABLE print_jobs ADD CONSTRAINT fail_job CHECK (false)');
  const failed = await post(cookie, raw).finally(() => db.query('ALTER TABLE print_jobs DROP CONSTRAINT fail_job'));
  await ledger(0, 0, 0);
  const fresh = touch();
  const results = [failed, await post(cookie, raw), await post(cookie, fresh), await post(cookie, fresh)];
  assert.deepEqual(results, [empty(500), empty(409), empty(201), empty(409)]);
  await ledger(1, 1, 1);
});

test('L2H: a short-only session cannot borrow a verified member device or revive its tap', async t => {
  const { post, touch } = await stationTrial(t), short = await login(), raw = touch();
  const unverified = await post(short, raw);
  provider.setSubject('member-b');
  const [other, device] = pair(await verifiedLogin());
  const mixed = await post([short, device].join('; '), touch());
  const replay = await post([other, device].join('; '), raw);
  assert.deepEqual([unverified, mixed, replay], [empty(401), empty(401), empty(409)]);
  await ledger(0, 0, 0);
});

test('L2H: a later touch or a stale report cannot complete a waiting request', async t => {
  const { post, touch, nfcTrial, reports, contact } = await stationTrial(t), cookie = await member();
  const raw = token();
  nfcTrial.readContact = async () => contact(raw);
  assert.deepEqual(await post(cookie, raw), empty(409));
  nfcTrial.readContact = async key => { now += 15000; return reports.get(key); };
  assert.deepEqual(await post(cookie, touch()), empty(409));
  await ledger(0, 0, 0);
});

test('L2H: exhausted markers leave no partial issuance', async t => {
  const { post, touch, nfcTrial } = await stationTrial(t);
  nfcTrial.markers.length = 0;
  assert.deepEqual(await post(await member(), touch()), empty(503));
  await ledger(0, 0, 0);
});

test('L2H: a stalled contact lookup cannot hold the request past the trial deadline', async t => {
  const { post, touch, nfcTrial } = await stationTrial(t), cookie = await member();
  const clock = new AbortController(), stalled = Promise.withResolvers<undefined>();
  t.mock.method(AbortSignal, 'timeout', () => clock.signal);
  nfcTrial.readContact = async () => { clock.abort(); return stalled.promise; };
  const pending = post(cookie, touch());
  try { assert.deepEqual(await Promise.race([pending, delay(1000, 'still waiting')]), empty(409)); }
  finally { stalled.resolve(undefined); await pending; }
  await ledger(0, 0, 0);
});

const statusPath = '/api/nfc/print-status';
const visible = (status: string) => [200, 'no-store', JSON.stringify({ status })];
async function issuedJob(t: TestContext) {
  const trial = await stationTrial(t), [short, device] = pair(await verifiedLogin());
  assert.ok(short && device);
  const cookie = [short, device].join('; ');
  now += ttl * 1000 - 2; // The touch advances the clock to 1 ms before short expiry.
  assert.deepEqual(await trial.post(cookie, trial.touch()), empty(201));
  const { rows: [{ id }] } = await db.query<{ id: string }>('SELECT id FROM print_jobs');
  async function get(current: string, query = `?jobId=${id}`) {
    const res = await fetch(new URL(statusPath + query, trial.url), { headers: current ? { cookie: current } : {} });
    assert.equal(res.headers.has('set-cookie'), false);
    return [res.status, res.headers.get('cache-control'), await res.text()];
  }
  return { ...trial, id, cookie, short, device, get };
}

test('L3: repeated reads use the short session then the device without extending idle time', async t => {
  const { id, short, device, cookie, get } = await issuedJob(t);
  const first = await get(short);
  now++;
  const reads = await Promise.all([device, cookie, device].map(c => get(c)));
  await ledger(1, 1, 1);
  assert.equal(await lastUse(), issuedAt);
  assert.equal((await fetch(`${base}${statusPath}?jobId=${id}`, { headers: { cookie } })).status, 404);
  assert.deepEqual([first, ...reads], Array(4).fill(visible('pending')));
});

test('L3: absent and expired credentials cannot read a job', async t => {
  const { get, short, cookie } = await issuedJob(t);
  now++;
  const anonymous = await get(''), expired = await get(short);
  now = issuedAt + 45 * day;
  assert.deepEqual([anonymous, expired, await get(cookie)], Array(3).fill(empty(401)));
});

test('L3: only one UUIDv7 job ID is accepted and the caller cannot supply the owner', async t => {
  const { get, cookie, id } = await issuedJob(t);
  const invalid = ['', '?jobId=x', `?jobId=${randomUUID()}`, `?jobId=${id.slice(0, 19)}f${id.slice(20)}`,
    `?jobId=${id}&jobId=${id}`, `?jobId=${id}&userId=other`];
  assert.deepEqual(await Promise.all(invalid.map(q => get(cookie, q))), invalid.map(() => empty(400)));
});

async function reprintedJob(t: TestContext) {
  const trial = await issuedJob(t);
  trial.claimed.add(trial.id);
  trial.successes.set(trial.id, ++now);
  assert.deepEqual(await trial.post(trial.cookie, trial.touch()), empty(201));
  const { rows: [{ id }] } = await db.query<{ id: string }>('SELECT id FROM print_jobs WHERE reprint_grant_id IS NOT NULL');
  return { ...trial, reprintId: id, reprint: `?jobId=${id}` };
}

test('L3: switching browser accounts hides both the first job and its reprint', async t => {
  const { get, cookie, reprint } = await reprintedJob(t);
  let browserCookie = cookie;
  const readBoth = () => Promise.all([get(browserCookie), get(browserCookie, reprint)]);
  const own = await readBoth();
  assert.deepEqual(await logout(browserCookie), signedOut);
  provider.setSubject('member-b');
  browserCookie = await member();
  assert.deepEqual(await readBoth(), [empty(404), empty(404)]);
  assert.deepEqual(own, [visible('printed'), visible('pending')]);
  await ledger(2, 1, 2);
});

test('L3: foreign, missing and ended jobs are indistinguishable without reading results', async t => {
  const { cookie, get, nfcTrial } = await issuedJob(t);
  nfcTrial.readPrint = () => { throw Error('unexpected lookup'); };
  provider.setSubject('member-b');
  const foreign = await get(await member());
  const missing = await get(cookie, `?jobId=${(await db.query('SELECT uuidv7() AS id')).rows[0].id}`);
  await db.query('UPDATE sticker_issuances SET ended_at = $1', [new Date(++now)]);
  assert.deepEqual([foreign, missing, await get(cookie)], Array(3).fill(empty(404)));
});

const seoulMidnight = Date.parse('2026-12-02T15:00:00Z');

test('L3D: Seoul midnight hides the open first print and reprint from their owner', async t => {
  const { get, device, reprint } = await reprintedJob(t);
  const readBoth = () => Promise.all([get(device), get(device, reprint)]);
  now = seoulMidnight - 1;
  assert.deepEqual(await readBoth(), [visible('printed'), visible('pending')]);
  now = seoulMidnight;
  assert.deepEqual(await readBoth(), [empty(404), empty(404)]);
  assert.equal(await lastUse(), issuedAt);
});

test('L3D: only today’s job reaches the print reader when both issuances are open', async t => {
  const { get, post, touch, device, nfcTrial } = await issuedJob(t);
  now = seoulMidnight - 1;
  nfcTrial.markers.push('0011');
  assert.deepEqual(await post(device, touch()), empty(201));
  assert.equal(now, seoulMidnight);
  const { rows } = await db.query(`SELECT j.id FROM print_jobs j JOIN sticker_issuances i ON i.id = j.issuance_id
    WHERE i.ended_at IS NULL ORDER BY i.issued_on`);
  assert.equal(rows.length, 2);
  const reader = t.mock.method(nfcTrial, 'readPrint');
  const previous = await get(device);
  assert.deepEqual(await get(device, `?jobId=${rows[1].id}`), visible('pending'));
  assert.deepEqual(reader.mock.calls.map(call => call.arguments[0]), [rows[1].id]);
  assert.deepEqual(previous, empty(404));
});

test('L3: the owner sees only the requested reprint status including unsent and unknown', async t => {
  const { get, cookie, reprint, nfcTrial } = await reprintedJob(t);
  const states = ['pending', 'unsent', 'unknown', 'printed'];
  const results = [];
  for (const status of states) {
    t.mock.method(nfcTrial, 'readPrint', (jobId: string) => ({ jobId, status, completedAt: now, detail: 'private' }));
    results.push(await get(cookie, reprint));
  }
  assert.deepEqual(results, states.map(visible));
  await ledger(2, 1, 2);
});

test('L3: mismatched, invalid or failed print lookups return an empty error', async t => {
  const { get, cookie, id, nfcTrial } = await issuedJob(t);
  const printed = { jobId: id, status: 'printed', completedAt: now };
  const results = [];
  for (const result of [null, { ...printed, jobId: 'different' }, { ...printed, status: 'invalid' },
    { ...printed, completedAt: now - 1 }, { ...printed, completedAt: now + 1 }, { ...printed, completedAt: NaN }]) {
    t.mock.method(nfcTrial, 'readPrint', () => result);
    results.push(await get(cookie));
  }
  nfcTrial.readPrint = () => { throw Error('private failure'); };
  results.push(await get(cookie));
  assert.deepEqual(results, results.map(() => empty(500)));
});

test('L5: owner GET checks each reprint against its request through now inclusive', async t => {
  const { id, cookie, get, post, touch, successes, claimed } = await issuedJob(t);
  claimed.add(id);
  const start = now;
  successes.set(id, start + 10);
  now = start + 19;
  const address = touch(); // Contact at +20, request processed at +100.
  now = start + 100;
  assert.deepEqual(await post(cookie, address), empty(201));
  const { rows: [second] } = await db.query('SELECT id FROM print_jobs WHERE reprint_grant_id IS NOT NULL');
  const query = `?jobId=${second.id}`;
  now = start + 110;
  for (const [ms, expected] of [[100, visible('printed')], [110, visible('printed')], [111, empty(500)],
    [100.5, empty(500)], [99, empty(500)]] as const) {
    successes.set(second.id, start + ms);
    assert.deepEqual(await get(cookie, query), expected, `completion at +${ms} ms`);
  }
  assert.deepEqual(await get(cookie), visible('printed'));
  now = start + 114;
  assert.deepEqual(await post(cookie, touch()), empty(409));
  await ledger(3, 1, 2);
});

test('L5: only an otherwise valid legacy reprint success becomes unknown', async t => {
  const { cookie, get, reprint, reprintId: jobId, id, nfcTrial } = await reprintedJob(t);
  await db.query('UPDATE print_jobs SET requested_at = NULL WHERE id = $1', [jobId]);
  assert.deepEqual(await get(cookie, reprint), visible('pending'));
  const printed = { jobId, status: 'printed' as const, completedAt: now };
  for (const invalid of [{ ...printed, jobId: id }, { ...printed, completedAt: now + 1 },
    { ...printed, completedAt: now - 3 }, { ...printed, completedAt: NaN }]) {
    nfcTrial.readPrint = () => invalid;
    assert.deepEqual(await get(cookie, reprint), empty(500));
  }
  nfcTrial.readPrint = () => printed;
  assert.deepEqual(await get(cookie, reprint), visible('unknown'));
  await ledger(2, 1, 2);
});

for (const time of ['before issuance', 'infinity', '-infinity', '290000-01-01']) {
  test(`L5: owner GET rejects a recorded request time of ${time}`, async t => {
    const { cookie, get, reprint, reprintId: jobId, successes } = await reprintedJob(t);
    const invalid = time === 'before issuance' ? new Date(now - 3) : time;
    await db.query('UPDATE print_jobs SET requested_at = $1 WHERE id = $2', [invalid, jobId]);
    successes.set(jobId, now);
    assert.deepEqual(await get(cookie, reprint), empty(500));
    assert.deepEqual(await get(cookie), visible('printed'));
    await ledger(2, 1, 2);
  });
}

test('L5: owner GET retains the issuance bound for a legacy first job', async t => {
  const { id, get, cookie, successes } = await issuedJob(t);
  await db.query('UPDATE print_jobs SET requested_at = NULL WHERE id = $1', [id]);
  successes.set(id, now - 1);
  assert.deepEqual(await get(cookie), empty(500));
  successes.set(id, now);
  assert.deepEqual(await get(cookie), visible('printed'));
  await ledger(1, 1, 1);
});

test('L5: owner GET also checks a recorded first request later than issuance', async t => {
  const { id, get, cookie, successes } = await issuedJob(t);
  successes.set(id, now);
  await db.query('UPDATE print_jobs SET requested_at = $1 WHERE id = $2', [new Date(++now), id]);
  assert.deepEqual(await get(cookie), empty(500));
  successes.set(id, now);
  assert.deepEqual(await get(cookie), visible('printed'));
});

test('L3: a claimed reprint stays unknown to its owner after another tap', async t => {
  const { device, get, post, touch, reprint, reprintId, claimed, nfcTrial } = await reprintedJob(t);
  t.mock.method(nfcTrial, 'readPrint', (jobId: string) => ({ jobId, status: 'unknown' }));
  assert.deepEqual(await get(device, reprint), visible('unknown'));
  const raw = touch();
  const claim = JSON.stringify({ token: raw, claimed: true });
  assert.deepEqual(await post(device, claim, { 'content-type': 'application/json' }), empty(400));
  assert.deepEqual(await post(device, raw, { 'x-job-claimed': 'true' }), empty(409));
  claimed.add(reprintId);
  assert.deepEqual(await post(device, raw), empty(409));
  const fresh = touch();
  assert.deepEqual(await post(device, fresh), empty(201));
  assert.deepEqual(await post(device, fresh), empty(409));
  assert.deepEqual(await post(device, touch()), empty(409));
  assert.deepEqual(await get(device, reprint), visible('unknown'));
  provider.setSubject('member-b');
  assert.deepEqual(await get(await member(), reprint), empty(404));
  now = seoulMidnight;
  assert.deepEqual(await get(device, reprint), empty(404));
  await ledger(5, 1, 3);
});

async function home(cookie = '', forged = '', origin = base) {
  const res = await fetch(origin + '/api/home' + (forged ? '?userId=' + forged : ''),
    { headers: { cookie, 'x-user-id': forged } });
  assert.equal(res.headers.has('set-cookie'), false);
  return [res.status, res.headers.get('cache-control'), res.ok ? await res.json() : await res.text()];
}
const welcome = (lastGym: string | null, ...previews: unknown[]) => [200, 'no-store', { lastGym, previews }];

test('H02: anonymous and expired sessions cannot read home', async () => {
  const cookie = await login();
  now += ttl * 1000;
  assert.deepEqual([await home(), await home(cookie)], [empty(401), empty(401)]);
});

test('H02: a generic owner is not a member session', async t => {
  const app = await buildRegistrationApi({ ...options, authenticate: async () => 'legacy-owner' });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  assert.deepEqual(await home('', '', await app.getUrl()), empty(401));
});

test('H02: a first visit lookup does not renew device access', async () => {
  const [, device] = pair(await verifiedLogin());
  now += 45 * day - 1;
  const before = await home(device);
  now++;
  assert.deepEqual([before, await home(device), await lastUse()], [welcome(null), empty(401), issuedAt]);
});

test('H02: only a dated QR registration by the session member counts', async () => {
  const a = await login(), user = await memberA();
  provider.setSubject('member-b');
  const b = await login();
  assert.equal(await claim(a), 201);
  const own = await home(a);
  await db.query('UPDATE sticker_claims SET owner_user_id = NULL');
  const legacy = await home(a);
  const invalid = [];
  for (const time of [null, '-infinity', new Date(now + 1)]) {
    await db.query('UPDATE sticker_claims SET owner_user_id = $1, registered_at = $2', [user, time]);
    invalid.push(await home(a));
  }
  now++;
  assert.deepEqual([own, legacy, ...invalid, await home(b, user), await home(a)],
    [welcome(options.gym), ...Array(5).fill(welcome(null)), welcome(options.gym)]);
});

test('H02: latest own QR or NFC visit wins without a print confirmation', async t => {
  const { post, touch } = await stationTrial(t), cookie = await member(), user = await memberA();
  await db.query(`INSERT INTO sticker_claims (gym_id, registered_on, registered_at, code, owner, owner_user_id)
    SELECT id, '2026-11-25', $1, $2, $3::text, $3::uuid FROM gyms WHERE slug = $4`,
    [new Date(now), codeA, user, otherGym]);
  const qr = await home(cookie);
  assert.deepEqual(await post(cookie, touch()), empty(201));
  const issued = await home(cookie);
  provider.setSubject('member-b');
  const stranger = await home(await member(), user);
  await db.query('UPDATE sticker_claims SET registered_at = $1', [new Date(++now)]);
  assert.deepEqual([qr, issued, stranger, await home(cookie)],
    [welcome(otherGym), welcome(options.gym), welcome(null), welcome(otherGym)]);
  await ledger(1, 1, 1);
});

for (const table of ['sticker_claims', 'sticker_issuances', 'clips']) {
  test('H02: failure reading ' + table + ' is not an empty home', async () => {
    const cookie = await login();
    assert.equal(await claim(cookie), 201);
    await db.query('ALTER TABLE ' + table + ' RENAME TO unavailable');
    try { assert.deepEqual(await home(cookie), empty(500)); }
    finally { await db.query('ALTER TABLE unavailable RENAME TO ' + table); }
  });
}

test('H02: a past NFC issuance still counts after it ends, a future one does not', async t => {
  const { post, touch } = await stationTrial(t), cookie = await member();
  assert.deepEqual(await post(cookie, touch()), empty(201));
  now--;
  const future = await home(cookie);
  now += day;
  await db.query('UPDATE sticker_issuances SET ended_at = $1', [new Date(now)]);
  assert.deepEqual([future, await home(cookie)], [welcome(null), welcome(options.gym)]);
});

test('H02: no visit and another member cannot expose even a thumbnail', async () => {
  const a = await login(), user = await memberA();
  const { clip, part } = memberClips(db, user, stored);
  await clip('own');
  await part('own', 'thumbnail', new Date(now));
  const first = await home(a);
  assert.equal(await claim(a), 201);
  provider.setSubject('member-b');
  const b = await login();
  assert.equal(await claim(b, codeB), 201);
  assert.deepEqual([first, await home(a), await home(b, user)],
    [welcome(null), welcome(options.gym, { id: 'own', status: 'preparing' }), welcome(options.gym)]);
});

test('H02: newest two visible cards expose only id and status across gyms and days', async () => {
  const cookie = await login();
  assert.equal(await claim(cookie), 201);
  const { clip, part, captured } = memberClips(db, await memberA(), stored);
  for (const [i, id] of ['old', 'second', 'first', 'stale', 'invalid', 'blocked', 'unknown'].entries()) {
    const reason = id === 'blocked' ? 'key_conflict' : id === 'unknown' ? 'unattributed' : null;
    await clip(id, reason, captured + i, otherGym);
    await part(id, 'thumbnail', new Date(id === 'stale' ? stored : now));
    if (id === 'second') await part(id, 'original');
    if (id === 'invalid') await part(id, 'original', '-infinity');
  }
  assert.deepEqual(await home(cookie), welcome(options.gym,
    { id: 'first', status: 'preparing' }, { id: 'second', status: 'ready' }));
});

for (const status of ['preparing', 'ready']) {
  test('H02: strict expiry for ' + status + ' keeps the visit', async () => {
    const cookie = await login();
    assert.equal(await claim(cookie), 201);
    const { clip, part } = memberClips(db, await memberA(), stored);
    await clip('edge');
    await part('edge', 'thumbnail', new Date(now));
    if (status === 'ready') await part('edge', 'original');
    now = (status === 'ready' ? expiresAt : issuedAt + 3_600_000) - 1;
    const before = await home(cookie);
    now++;
    const exact = await home(cookie);
    now++;
    assert.deepEqual([before, exact, await home(cookie)],
      [welcome(options.gym, { id: 'edge', status }), welcome(options.gym), welcome(options.gym)]);
  });
}
