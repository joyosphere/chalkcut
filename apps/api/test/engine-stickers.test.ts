import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { localIssuer } from './local-issuer.js';
import { buildApi } from '../checkin.js';
import { checkinSessions } from '../checkin-session.js';
import { EngineStickersModule } from '../engine-stickers.js';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host?.startsWith('/tmp/chalkcut-pg.')) throw Error('Use npm test for a private PostgreSQL cluster');
const config = { host, port: 5432, database: 'postgres', user: 'fixture' };
const db = new pg.Pool(config);
const endpoint = '/api/engine/active-stickers';
const gym = 'engine-fixture-a';
const otherGym = 'engine-fixture-b';
const engines = new Map([['engine-a', gym], ['engine-b', otherGym]]);
const beforeMidnight = '2026-11-25T14:59:59.999Z';
const midnight = '2026-11-25T15:00:00.000Z';
let instant = midnight;
let clockReads = 0;
const options = {
  db, now: () => { clockReads++; return new Date(instant); },
  verifyEngineToken: async (token: string) => engines.get(token),
};

const api = await NestFactory.create<NestFastifyApplication>(
  EngineStickersModule.register(options), new FastifyAdapter(), { logger: false },
);
let url: string, member: string, memberCookie: string;
before(async () => {
  await db.query('INSERT INTO gyms (slug) VALUES ($1), ($2)', [gym, otherGym]);
  const sessions = checkinSessions(db, options.now, 3600);
  memberCookie = (await sessions.issue({ issuer: 'urn:chalkcut:engine-test', subject: 'member' })).split(';')[0];
  const user = await sessions.owner(memberCookie);
  assert.ok(user);
  member = user.userId;
  await api.listen(0, '127.0.0.1');
  url = (await api.getUrl()) + endpoint;
});
beforeEach(async () => {
  instant = midnight;
  await db.query('DELETE FROM sticker_claims WHERE gym_id IN (SELECT id FROM gyms WHERE slug IN ($1, $2))', [gym, otherGym]);
  await db.query('DELETE FROM issued_sticker_labels WHERE gym_id IN (SELECT id FROM gyms WHERE slug IN ($1, $2))', [gym, otherGym]);
});
after(async () => { await api.close(); await db.end(); });

async function issue(marker: number, at = midnight, slug = gym) {
  const code = randomBytes(16).toString('hex');
  await db.query(`INSERT INTO issued_sticker_labels (gym_id, issued_at, marker_id, qr_code, request_id)
    SELECT id, $2, $3, $4, gen_random_uuid() FROM gyms WHERE slug = $1`, [slug, at, marker, code]);
  return code;
}

async function claim(code: string, { slug = gym, day = '2026-11-26', at = midnight, user = member }: {
  slug?: string; day?: string; at?: string | null; user?: string | null;
} = {}) {
  await db.query(`INSERT INTO sticker_claims (gym_id, registered_on, registered_at, code, owner, owner_user_id)
    SELECT id, $2, $3, $4, $5, $6 FROM gyms WHERE slug = $1`, [slug, day, at, code, member, user]);
}

async function readResponse(response: Response) {
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.text();
  // Never print a scan code, member UUID or request UUID in an assertion diff.
  for (const value of [body, ...response.headers.values()]) {
    assert.ok(!/[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i.test(value), 'private identifier in response');
  }
  return body;
}

async function expectMarkers(markerIds: readonly number[], {
  registeredOn = '2026-11-26', token = 'engine-a', expectedGym = gym, query = '',
} = {}) {
  clockReads = 0;
  const response = await fetch(url + query, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200);
  assert.equal(clockReads, 1);
  assert.deepEqual(JSON.parse(await readResponse(response)), { gym: expectedGym, registeredOn, markerIds });
}

test('engine lookup rejects missing, wrong and member credentials', async () => {
  for (const headers of [
    {}, { authorization: 'Bearer wrong' }, { authorization: 'Basic engine-a' },
    { cookie: 'session=member-fixture' }, { authorization: 'Bearer member-fixture' },
    { cookie: memberCookie }, { authorization: 'Bearer printer-fixture' },
  ] as Record<string, string>[]) {
    const response = await fetch(url, { headers });
    assert.equal(response.status, 401);
    await readResponse(response);
  }
});

test('L3b-1: verified engine receives an empty marker list before registrations', async () => {
  instant = '2026-11-24T14:59:59.999Z';
  await issue(42, instant);
  await expectMarkers([], { registeredOn: '2026-11-24' });
});

const forged = '?gym=engine-fixture-b&registeredOn=2026-11-24&now=2099-01-01';
for (const [token, expectedGym, at, day, markers] of [
  ['engine-a', gym, beforeMidnight, '2026-11-25', [3]],
  ['engine-a', gym, midnight, '2026-11-26', [0, 2, 10, 49]],
  ['engine-b', otherGym, midnight, '2026-11-26', [7]],
] as const) {
  test(`L3b-1: ${token} receives only its sorted markers on ${day} despite forged query parameters`, async () => {
    await claim(await issue(3, beforeMidnight), { day: '2026-11-25', at: beforeMidnight });
    for (const marker of [49, 10, 0, 2]) await claim(await issue(marker));
    await claim(await issue(7, midnight, otherGym), { slug: otherGym });
    instant = at;
    await expectMarkers(markers, { registeredOn: day, token, expectedGym, query: forged });
  });
}

test('L3b-2: neither an unclaimed label nor a claim for an unissued QR activates a marker', async () => {
  await issue(8);
  await claim(randomBytes(16).toString('hex'));
  await expectMarkers([]);
});

const later = '2026-11-25T15:10:00.000Z';
for (const [reason, issuedAt, issuedGym, registration] of [
  ['an owner string without a member reference', midnight, gym, { user: null }],
  ['a missing registration time', midnight, gym, { at: null }],
  ['a future registration', midnight, gym, { at: '2026-11-25T15:20:00.001Z' }],
  ['a registration before issuance', later, gym, { at: midnight }],
  ['a label from another gym', midnight, otherGym, {}],
  ['a label from the previous Seoul day', beforeMidnight, gym, {}],
] as const) {
  test(`L3b-2: exclude ${reason} alongside a valid registration`, async () => {
    instant = '2026-11-25T15:20:00.000Z';
    await claim(await issue(4), { at: later });
    await claim(await issue(11, issuedAt, issuedGym), registration);
    await expectMarkers([4], { query: forged });
  });
}

test('L3b-2: a PostgreSQL error is not an empty marker list', async t => {
  const unavailable = new pg.Pool({ ...config, options: '-c search_path=pg_catalog' });
  t.after(() => unavailable.end());
  const app = await NestFactory.create<NestFastifyApplication>(
    EngineStickersModule.register({ ...options, db: unavailable }), new FastifyAdapter(), { logger: false },
  );
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const response = await fetch((await app.getUrl()) + endpoint, { headers: { authorization: 'Bearer engine-a' } });
  assert.equal(response.status, 500);
  assert.ok(!(await readResponse(response)).includes('markerIds'));
});

test('the default check-in app does not publish the provisional engine route', async t => {
  const issuer = await localIssuer();
  t.after(() => issuer.close());
  const checkin = await buildApi({
    db, now: options.now, codes: new Set<string>(),
    login: { config: issuer.config, origin: new URL('https://checkin.example'), sessionSeconds: 60, report: () => {} },
  });
  try {
    await checkin.listen(0, '127.0.0.1');
    const response = await fetch((await checkin.getUrl()) + endpoint, {
      headers: { authorization: 'Bearer engine-a' },
    });
    assert.equal(response.status, 404);
  } finally { await checkin.close(); }
});
