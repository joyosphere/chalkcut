import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test, type TestContext } from 'node:test';
import pg from 'pg';
import { chromium, webkit } from 'playwright';
import { buildApi } from '../checkin.js';
import { issueStickerLabel } from '../issue-sticker-label.js';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Use npm test for a private PostgreSQL cluster');
const db = new pg.Pool({ host, database: 'postgres', port: 5432, user: 'fixture' });
const auth = '/api/gyms/theclimb-seongsu/auth';
const unissued = 'a'.repeat(32);
const options = { db, gym: 'theclimb-seongsu', codes: new Set(['A1', unissued]), now: () => new Date('2026-11-25T08:00:00Z') };
const api = await buildApi({ ...options, login: { dev: true, sessionSeconds: 60 } });
let base: string, qrCode: string;
before(async () => {
  await api.listen(0, 'localhost');
  base = `http://localhost:${(api.getHttpServer().address() as AddressInfo).port}`;
});
beforeEach(async () => {
  await db.query('TRUNCATE print_jobs, sticker_issuances, issued_sticker_labels, clip_objects, clips, sticker_claims, device_session_links, device_sessions, sessions, auth_identities, users');
  const label = await issueStickerLabel(options, options.gym, randomUUID());
  assert.equal(label.status, 'issued');
  qrCode = label.qrCode;
});
after(async () => { await api.close(); await db.end(); });

async function signIn(member: string, from = '') {
  const res = await fetch(`${base}${auth}/dev?${from}member=${member}`, { redirect: 'manual' });
  assert.equal(await res.text(), '');
  return res;
}
// The redirect and cookie a verified Google callback gives (login-session.test.ts).
async function session(member: string, from = '', to = '/gyms/theclimb-seongsu/checkin/sticker') {
  const res = await signIn(member, from);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), to);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const cookie = res.headers.getSetCookie().find(c => c.startsWith('__Host-checkin-session='));
  assert.ok(cookie, 'service session cookie was issued');
  for (const attr of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=60']) assert.ok(cookie.split('; ').includes(attr), attr);
  assert.doesNotMatch(cookie, /Domain=/i);
  return cookie.split(';')[0];
}
async function claim(cookie: string, owner?: string, code = qrCode) {
  const res = await fetch(base + '/api/check-in', { method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ code, owner, owner_user_id: owner, userId: owner, gym: 'elsewhere', gym_id: -1 }) });
  assert.equal(await res.text(), '');
  return res.status;
}
const members = async () => (await db.query(
  'SELECT u.id, i.issuer, i.subject FROM users u JOIN auth_identities i ON i.user_id = u.id ORDER BY i.subject')).rows;
const owners = async () => (await db.query('SELECT owner FROM sticker_claims')).rows.map(r => r.owner);

test('L3-3: dev login cannot register a configured code without issuance', async () => {
  const cookie = await session('a');
  assert.equal(await claim(cookie, undefined, 'A1'), 404);
  assert.equal(await claim(cookie, undefined, unissued), 404);
  assert.deepEqual(await owners(), []);
});

test('member A signs in, registers a sticker and returns as the same member', async () => {
  const first = await session('a');
  assert.equal(await claim(first), 201);
  const again = await session('a');
  assert.notEqual(again, first);
  const [a, ...others] = await members();
  assert.deepEqual([a.issuer, a.subject, others], ['urn:chalkcut:dev-login', 'member-a', []]);
  assert.deepEqual((await db.query('SELECT DISTINCT user_id FROM sessions')).rows, [{ user_id: a.id }]);
  assert.deepEqual(await owners(), [a.id]);
});

test("member B cannot take member A's sticker; the two are separate members", async () => {
  const a = await session('a'), b = await session('b');
  const rows = await members();
  assert.deepEqual(rows.map(r => r.subject), ['member-a', 'member-b']);
  assert.notEqual(rows[0].id, rows[1].id);
  assert.equal(await claim(a, rows[1].id), 201);
  assert.equal(await claim(b), 409);
  assert.deepEqual(await owners(), [rows[0].id]);
  const saved = await db.query('SELECT g.slug, c.owner_user_id FROM sticker_claims c JOIN gyms g ON g.id = c.gym_id');
  assert.deepEqual(saved.rows, [{ slug: 'theclimb-seongsu', owner_user_id: rows[0].id }]);
});

test('a value other than a fixed member is refused without a session or a member', async () => {
  for (const member of ['c', '', 'A', 'member-a', 'a&member=b', '__proto__']) {
    const res = await signIn(member);
    assert.equal(res.status, 400, member);
    assert.deepEqual(res.headers.getSetCookie(), [], member);
  }
  assert.deepEqual((await db.query(`SELECT (SELECT count(*)::int FROM users) AS users,
    (SELECT count(*)::int FROM sessions) AS sessions`)).rows, [{ users: 0, sessions: 0 }]);
});

test('a dev sign-in started from the library keeps that destination through the picker', async () => {
  const start = await fetch(`${base}${auth}/google?next=clips`, { redirect: 'manual' });
  assert.equal(start.headers.get('location'), `${auth}/dev?next=clips`);
  const picker = await fetch(`${base}${auth}/dev?next=clips`);
  assert.match(await picker.text(), /href="\?next=clips&amp;member=a"[\s\S]*href="\?next=clips&amp;member=b"/);
  assert.deepEqual(picker.headers.getSetCookie(), []);
  assert.deepEqual(await members(), []);
  assert.equal(await claim(await session('a', 'next=clips&', '/clips')), 201);
});

test('a dev sign-in from home keeps home through the picker and issues a session without printing', async () => {
  const start = await fetch(`${base}${auth}/google?next=home`, { redirect: 'manual' });
  assert.equal(start.headers.get('location'), `${auth}/dev?next=home`);
  const picker = await fetch(`${base}${auth}/dev?next=home`);
  assert.match(await picker.text(), /href="\?next=home&amp;member=a"[\s\S]*href="\?next=home&amp;member=b"/);
  assert.deepEqual(await members(), []);
  const cookie = await session('a', 'next=home&', '/');
  assert.equal((await fetch(base + '/api/session', { headers: { cookie } })).status, 204);
  assert.equal((await db.query('SELECT FROM print_jobs')).rowCount, 0);
});

for (const [next, entrance] of [['poster', '/?entrance=poster'], ['onsite', '/?entrance=station']]) {
  test(`${next} dev sign-in returns two distinct members without issuing or printing`, async () => {
    const start = await fetch(`${base}${auth}/google?next=${next}`, { redirect: 'manual' });
    assert.equal(start.headers.get('location'), `${auth}/dev?next=${next}`);
    const picker = await fetch(`${base}${auth}/dev?next=${next}`);
    assert.match(await picker.text(), new RegExp(String.raw`href="\?next=${next}&amp;member=a"[\s\S]*href="\?next=${next}&amp;member=b"`));
    for (const member of ['a', 'b']) {
      const cookie = await session(member, 'next=' + next + '&', entrance);
      assert.equal((await fetch(base + '/api/session', { headers: { cookie } })).status, 204);
    }
    assert.deepEqual((await members()).map(row => row.subject), ['member-a', 'member-b']);
    assert.equal((await db.query('SELECT DISTINCT user_id FROM sessions')).rowCount, 2);
    assert.equal((await db.query('SELECT FROM sticker_issuances')).rowCount, 0);
    assert.equal((await db.query('SELECT FROM print_jobs')).rowCount, 0);
  });
}

test('a dev sign-in naming any other destination is refused without a session', async () => {
  const queries = ['https://evil.example', '//evil.example', '/admin', 'sticker', ''].map(next => `next=${encodeURIComponent(next)}`);
  for (const query of [...queries, 'next=clips&next=clips', 'next=home&next=home', 'next=poster&next=poster',
    'next=poster&next=home', 'next=/poster', 'next=onsite&next=onsite', 'next=onsite&next=poster', 'next=station', 'next=constructor']) {
    for (const url of [`${auth}/google?${query}`, `${auth}/dev?${query}&member=a`]) {
      const res = await fetch(base + url, { redirect: 'manual' });
      assert.deepEqual([res.status, res.headers.get('location'), res.headers.getSetCookie()], [400, null, []], url);
      assert.equal(await res.text(), '');
      assert.equal(res.headers.get('cache-control'), 'no-store', url);
    }
  }
  assert.deepEqual(await members(), []);
});

test('the dev sign-in answers only connections made to this machine over loopback', async () => {
  assert.equal((await api.inject({ url: '/api/session' })).headers['x-sign-in'], 'disabled');
  for (const url of [auth + '/google', auth + '/dev', auth + '/dev?member=a']) {
    // An injected request has no loopback local address, like one a load balancer forwards to the task.
    assert.equal((await api.inject({ url })).statusCode, 404, url);
  }
  assert.deepEqual(await members(), []);
});

test('C9a-1: dev logout requires this loopback connection, host, port and scheme', async () => {
  const cookie = await session('a'), other = await session('a');
  const path = '/api/session/logout', method = 'POST', host = new URL(base).host;
  const headers = { cookie, 'x-checkin-action': 'sign-out', origin: base, host };
  const injected = await api.inject({ method, url: path, headers });
  const refused = [[injected.statusCode, injected.headers['set-cookie'], injected.headers['cache-control']]];
  const foreign = host.replace('localhost', 'other.example');
  for (const [origin, authority] of [
    [`https://${host}`, host], ['http://localhost:1', host], ['http://localhost:1', 'localhost:1'],
    [`http://${foreign}`, foreign], [base.replace('localhost', '127.0.0.1'), host],
  ]) {
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      http.request(base + path, { method, headers: { ...headers, origin, host: authority,
        'x-forwarded-host': authority, 'x-forwarded-proto': 'https' } }, resolve).on('error', reject).end();
    });
    res.resume();
    refused.push([res.statusCode, res.headers['set-cookie'], res.headers['cache-control']]);
  }
  assert.deepEqual(refused, Array(6).fill([403, undefined, 'no-store']));
  assert.equal(await claim(cookie), 201);
  const res = await fetch(base + path, { method, headers });
  assert.deepEqual([res.status, await res.text(), res.headers.get('cache-control')], [204, '', 'no-store']);
  assert.deepEqual([await claim(cookie), await claim(other)], [401, 409]);
});

test('C9a-2: WebKit removes the dev session cookie on same-origin HTTPS logout', async t => {
  const pem = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', process.platform === 'darwin' ? '/dev/stdout' : '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const tls = https.createServer({ key: pem, cert: pem }, api.getHttpAdapter().getInstance().routing);
  t.after(() => { tls.closeAllConnections(); tls.close(); });
  await new Promise<void>(resolve => tls.listen(0, 'localhost', resolve));
  const origin = `https://localhost:${(tls.address() as AddressInfo).port}`;
  const browser = await webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  await page.goto(`${origin}${auth}/dev?member=a`);
  assert.deepEqual((await page.context().cookies()).map(c => c.name), ['__Host-checkin-session']);
  assert.equal(await page.evaluate(() => fetch('/api/session/logout', {
    method: 'POST', headers: { 'X-Checkin-Action': 'sign-out' },
  }).then(r => r.status)), 204);
  assert.deepEqual(await page.context().cookies(), []);
});

// WebKit keeps Secure cookies only over HTTPS, so it reaches the loopback API through a TLS proxy with a throwaway certificate.
async function tlsProxy(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'chalkcut-tls-'));
  t.after(() => rm(dir, { recursive: true }));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
  const proxy = https.createServer({ key: await readFile(join(dir, 'key.pem')), cert: await readFile(join(dir, 'cert.pem')) },
    (req, res) => req.pipe(http.request(base + req.url, { method: req.method, headers: req.headers }, reply => {
      res.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(res);
    })));
  await new Promise<void>(resolve => { proxy.listen(0, 'localhost', resolve); });
  t.after(() => { proxy.closeAllConnections(); proxy.close(); });
  return `https://localhost:${(proxy.address() as AddressInfo).port}`;
}

for (const [engine, browserType, scheme] of [['chromium', chromium, 'http'], ['webkit', webkit, 'https']] as const) {
  test(`${engine}: the session from the dev sign-in on ${scheme}://localhost is kept and sent with a registration`, async t => {
    const origin = scheme === 'https' ? await tlsProxy(t) : base;
    const browser = await browserType.launch();
    t.after(() => browser.close());
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    await page.goto(origin + auth + '/google');
    await page.getByRole('link', { name: 'Sign in as member A' }).click();
    await page.waitForURL(origin + '/gyms/theclimb-seongsu/checkin/sticker');
    assert.deepEqual((await context.cookies()).map(c => [c.name, c.secure, c.httpOnly, c.sameSite]),
      [['__Host-checkin-session', true, true, 'Lax']]);
    assert.equal(await page.evaluate(code => fetch('/api/check-in', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) }).then(r => r.status), qrCode), 201);
  });
}
