import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type IncomingMessage, request } from 'node:http';
import { text } from 'node:stream/consumers';
import { after, before, beforeEach, test, type TestContext } from 'node:test';
import { Configuration } from 'openid-client';
import pg from 'pg';
import { buildCheckinApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { renderStickerZpl } from '../src/render-sticker-zpl.js';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Use npm test for a private PostgreSQL cluster');
const config = { host, database: 'postgres', port: 5432, user: 'fixture' };
const db = new pg.Pool(config);
const gym = 'theclimb-seongsu', other = 'printer-other';
const secret = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const printer = secret(), engine = secret(), authorization = `Bearer ${printer}`;
const reader = `Bearer ${engine}`;
const data = (requestId: string = randomUUID()) => ({ gym, requestId });
const instant = '2026-12-13T15:00:00.000Z';

before(async () => { await db.query('INSERT INTO gyms (slug) VALUES ($1)', [other]); });
beforeEach(async t => {
  assert.ok('mock' in t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(instant) });
  await db.query('TRUNCATE issued_sticker_labels, sticker_claims');
});
after(async () => { await db.end(); });

async function serve(t: TestContext, mode = 'disabled', { printing = true, reading = true, pool = db } = {}) {
  const settings = readConfig({ AUTH_MODE: mode, PUBLIC_ORIGIN: 'https://localhost', DATABASE_URL: 'postgres://localhost/test',
    STICKER_CODES: '[]', GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: secret(),
    ENGINE_READER_TOKEN_SHA256: reading ? digest(engine) : undefined,
    STICKER_PRINTER_TOKEN_SHA256: printing ? digest(printer) : undefined });
  const app = await buildCheckinApp(settings, pool, async () => new Configuration({ issuer: 'https://issuer.invalid' }, 'fixture'));
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  return app.getUrl();
}

// Send separate Authorization fields on the wire, without fetch combining them first.
async function post(url: string, body: unknown, status: number, headers: Record<string, string | string[]> = { authorization }) {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    request(`${url}/api/device/sticker-labels`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
      resolve).on('error', reject).end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  assert.equal(response.statusCode, status);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.ok(!response.headers['set-cookie'] && !response.headers.location);
  assert.ok(!response.rawHeaders.some(h => h.includes(printer) || /[0-9a-f]{32}|[0-9a-f-]{36}/i.test(h)));
  if (status === 200) assert.match(response.headers['content-type'] ?? '', /^text\/plain(?:;|$)/);
  else assert.ok((await text(response)).length === 0, 'error body must be empty');
  return response;
}

async function count(expected: number) {
  assert.equal((await db.query('SELECT FROM issued_sticker_labels')).rowCount, expected);
  assert.equal((await db.query('SELECT FROM sticker_claims')).rowCount, 0);
}

async function stored(requestId: string) {
  await count(1);
  const { rows } = await db.query(`SELECT marker_id, qr_code FROM issued_sticker_labels JOIN gyms ON id = gym_id
    WHERE slug = $1 AND request_id = $2 AND issued_on = '2026-12-14'`, [gym, requestId]);
  assert.equal(rows.length, 1);
  return renderStickerZpl({ markerId: rows[0].marker_id, qrCode: rows[0].qr_code });
}

for (const mode of ['disabled', 'dev', 'google']) {
  test(`L4-1: ${mode} issues one ZPL for concurrent retries without registration`, async t => {
    const url = await serve(t, mode), body = data();
    const replies = await Promise.all([post(url, body, 200), post(url, body, 200)]);
    const expected = await stored(body.requestId);
    for (const reply of replies) assert.ok(await text(reply) === expected, 'must match exactly one stored label');
  });
}

test('L4-1: losing the response body and retrying recovers the same label', async t => {
  const url = await serve(t), body = data();
  (await post(url, body, 200)).destroy();
  const expected = await stored(body.requestId);
  assert.ok(await text(await post(url, body, 200)) === expected);
  await count(1);
});

test('L4-2: no printer digest leaves the endpoint unavailable', async t => {
  await post(await serve(t, 'dev', { printing: false }), data(), 404);
  await count(0);
});

for (const [name, headers] of Object.entries<Record<string, string | string[]>>({
  missing: {}, engine: { authorization: reader }, wrong: { authorization: `Bearer ${secret()}` },
  digest: { authorization: `Bearer ${digest(printer)}` }, basic: { authorization: `Basic ${printer}` },
  duplicate: { authorization: [authorization, authorization] }, mixed: { authorization: [authorization, reader] },
  reversed: { authorization: [reader, authorization] }, combined: { authorization: `${authorization}, ${reader}` },
})) {
  test(`L4-2: reject ${name} authorization`, async t => {
    await post(await serve(t), data(), 401, headers);
    await count(0);
  });
}

test('L4-2: a live member session cannot issue labels', async t => {
  const url = await serve(t, 'dev');
  const login = await fetch(`${url}/api/gyms/theclimb-seongsu/auth/dev?member=a`, { redirect: 'manual' });
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  assert.equal((await fetch(`${url}/api/session`, { headers: { cookie } })).status, 204);
  await post(url, data(), 401, { cookie });
  await count(0);
});

test('L4-1: the body cannot select another existing gym', async t => {
  await post(await serve(t), { ...data(), gym: other }, 404);
  await count(0);
});

test('L4-1: a missing configured gym is not created', async t => {
  await db.query("UPDATE gyms SET slug = 'printer-absent' WHERE slug = $1", [gym]);
  t.after(() => db.query("UPDATE gyms SET slug = $1 WHERE slug = 'printer-absent'", [gym]));
  await post(await serve(t), data(), 404);
  await count(0);
});

for (const [name, body] of Object.entries({
  uuid: data('not-a-uuid'), missingId: { gym }, missingGym: { requestId: randomUUID() }, malformed: '{"gym":',
  nonString: { ...data(), gym: [gym] }, extra: { ...data(), markerId: 42 }, null: null,
  emptyGym: { ...data(), gym: '' },
})) {
  test(`L4-1: reject invalid body: ${name}`, async t => {
    await post(await serve(t), body, 400);
    await count(0);
  });
}

for (const [name, slug, time, size, status] of [
  ['other gym UUID', other, instant, 1, 409], ['yesterday UUID', gym, '2026-12-13T14:59:59Z', 1, 409],
  ['exhaustion', gym, instant, 50, 422],
] as const) {
  test(`L4-1: ${name} returns no label`, async t => {
    const { rows } = await db.query(`INSERT INTO issued_sticker_labels (request_id, gym_id, issued_at, marker_id, qr_code)
      SELECT gen_random_uuid(), id, $2, n, encode(uuid_send(gen_random_uuid()), 'hex')
      FROM gyms CROSS JOIN generate_series(0, $3::int - 1) n WHERE slug = $1 RETURNING request_id`, [slug, time, size]);
    await post(await serve(t), data(status === 409 ? rows[0].request_id : randomUUID()), status);
    await count(size);
  });
}

test('L4-1: PostgreSQL failure returns an empty 500', async t => {
  const unavailable = new pg.Pool({ ...config, options: '-c search_path=pg_catalog' });
  t.after(() => unavailable.end());
  await post(await serve(t, 'disabled', { pool: unavailable }), data(), 500);
  await count(0);
});

test('L4-1: unsupported request encoding returns an empty 400', async t => {
  await post(await serve(t), data(), 400, { authorization, 'content-type': 'application/x-www-form-urlencoded' });
  await count(0);
});

for (const [configured, status] of [[false, 404], [true, 401]] as const) {
  test(`L4-2: unauthenticated malformed JSON returns ${status} before parsing`, async t => {
    await post(await serve(t, 'disabled', { printing: configured }), '{', status, {});
    await count(0);
  });
}

const markers = '/api/engine/active-stickers';
async function read(url: string, headers: Record<string, string | string[]> = { authorization: reader }) {
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    request(url + markers, { headers }, resolve).on('error', reject).end();
  });
  const body = await text(response);
  assert.ok(![body, ...response.rawHeaders].some(value => value.includes(engine) || value.includes(printer)));
  if (response.statusCode !== 404) assert.equal(response.headers['cache-control'], 'no-store');
  return response.statusCode;
}

for (const mode of ['disabled', 'dev', 'google']) {
  test(`L3c-1: ${mode} exposes lookup only with a reader digest`, async t => {
    const printerOnly = await serve(t, mode, { reading: false });
    const readerOnly = await serve(t, mode, { printing: false });
    assert.deepEqual([await read(printerOnly), await read(readerOnly)], [404, 200]);
    assert.equal(await read(printerOnly, { authorization }), 404);
    assert.equal(await read(await serve(t, mode, { reading: false, printing: false })), 404);
    await post(readerOnly, data(), 404, { authorization: reader });
  });

  test(`L3c-2: ${mode} returns only registered Seongsu markers despite a forged gym`, async t => {
    const url = await serve(t, mode);
    await db.query(`WITH member AS (INSERT INTO users (id) VALUES (gen_random_uuid()) RETURNING id),
      labels AS (INSERT INTO issued_sticker_labels (request_id, gym_id, issued_at, marker_id, qr_code)
        SELECT gen_random_uuid(), id, $1, marker, encode(uuid_send(gen_random_uuid()), 'hex')
        FROM gyms JOIN (VALUES ($2::text, 9), ($2, 2), ($2, 3), ($3::text, 7)) v(slug, marker) USING (slug)
        RETURNING *)
      INSERT INTO sticker_claims (gym_id, registered_on, registered_at, code, owner, owner_user_id)
      SELECT gym_id, issued_on, issued_at, qr_code, id::text, id FROM labels, member WHERE marker_id <> 3`,
      [instant, gym, other]);
    const res = await fetch(`${url}${markers}?gym=${other}&registeredOn=2000-01-01`, { headers: { authorization: reader } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { gym, registeredOn: '2026-12-14', markerIds: [2, 9] });
  });

  test(`L3c-2: ${mode} reader cannot issue labels or authenticate a member`, async t => {
    const url = await serve(t, mode), headers = { authorization: reader };
    await post(url, data(), 401, headers);
    await count(0);
    assert.equal((await fetch(`${url}/api/session`, { headers })).status, 401);
    assert.equal(await read(url, headers), 200);
  });
}

for (const [name, headers] of Object.entries<Record<string, string | string[]>>({
  missing: {}, printer: { authorization }, wrong: { authorization: `Bearer ${secret()}` },
  digest: { authorization: `Bearer ${digest(engine)}` }, basic: { authorization: `Basic ${engine}` },
  duplicate: { authorization: [reader, reader] }, mixed: { authorization: [reader, authorization] },
  reversed: { authorization: [authorization, reader] }, combined: { authorization: `${reader}, ${authorization}` },
})) {
  test(`L3c-2: reject ${name} authorization on engine lookup with login disabled`, async t => {
    assert.equal(await read(await serve(t), headers), 401);
  });
}

test('L3c-2: a live member session cannot read markers', async t => {
  const url = await serve(t, 'dev');
  const login = await fetch(`${url}/api/gyms/${gym}/auth/dev?member=a`, { redirect: 'manual' });
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  assert.equal((await fetch(`${url}/api/session`, { headers: { cookie } })).status, 204);
  assert.equal(await read(url, { cookie }), 401);
});
