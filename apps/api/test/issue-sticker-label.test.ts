import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import pg from 'pg';
import { issueStickerLabel } from '../issue-sticker-label.js';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Use npm test for a private PostgreSQL cluster');
const config = { host, port: 5432, database: 'postgres', user: 'fixture', max: 1, connectionTimeoutMillis: 5000 };
const db = new pg.Pool(config);
const peer = new pg.Pool(config);
const gym = 'label-a', other = 'label-b';
const now = () => new Date('2026-12-13T14:59:59.999Z');
const midnight = () => new Date('2026-12-13T15:00:00.000Z');
const options = { db, now };
type Result = Awaited<ReturnType<typeof issueStickerLabel>>;

before(async () => { await db.query('INSERT INTO gyms (slug) VALUES ($1), ($2)', [gym, other]); });
beforeEach(async () => { await db.query('DELETE FROM issued_sticker_labels'); });
after(async () => {
  try {
    await db.query('DELETE FROM issued_sticker_labels');
    await db.query('DELETE FROM gyms WHERE slug IN ($1, $2)', [gym, other]);
  } finally { await Promise.all([db.end(), peer.end()]); }
});

// Never include the scan code in a failed assertion's diff.
function statusOnly(result: Result, status: string) {
  assert.equal(result.status, status);
  assert.deepEqual(Object.keys(result), ['status']);
}

async function seed(count = 1, slug = gym) {
  const { rows } = await db.query(`INSERT INTO issued_sticker_labels (gym_id, issued_at, marker_id, request_id, qr_code)
    SELECT id, $2, n, gen_random_uuid(), encode(uuid_send(gen_random_uuid()), 'hex')
    FROM gyms CROSS JOIN generate_series(0, $3::int - 1) n WHERE slug = $1
    RETURNING request_id, marker_id, qr_code`, [slug, now(), count]);
  return rows[0];
}

test('L2-1: one clock reading issues one label without a member or claim', async () => {
  let calls = 0;
  const id = randomUUID();
  const result = await issueStickerLabel({ db, now: () => ++calls === 1 ? now() : midnight() }, gym, id);
  assert.equal(result.status, 'issued');
  assert.equal(calls, 1);
  const { rows } = await db.query(`SELECT slug, request_id, issued_at, issued_on::text, marker_id, qr_code = $1 AS matched
    FROM issued_sticker_labels JOIN gyms ON gym_id = id`, [result.qrCode]);
  assert.deepEqual(rows, [{ slug: gym, request_id: id, issued_at: now(), issued_on: '2026-12-13',
    marker_id: result.markerId, matched: true }]);
  assert.equal((await db.query('SELECT FROM sticker_claims')).rowCount, 0);
  assert.equal((await db.query('SELECT FROM users')).rowCount, 0);
});

test('L2-1: a retry returns the original label without changing the issue time', async () => {
  const id = randomUUID();
  const earlier = () => new Date(now().getTime() - 60000);
  const first = await issueStickerLabel({ db, now: earlier }, gym, id);
  const retry = await issueStickerLabel(options, gym, id.toUpperCase());
  assert.equal(retry.status, 'issued');
  assert.ok(isDeepStrictEqual(retry, first));
  assert.deepEqual((await db.query('SELECT issued_at FROM issued_sticker_labels')).rows, [{ issued_at: earlier() }]);
});

for (const [scope, slug, clock] of [['another gym', other, now], ['Seoul midnight', gym, midnight]] as const) {
  test(`L2-1: ${scope} cannot recover a label by request ID`, async () => {
    const original = await seed();
    statusOnly(await issueStickerLabel({ db, now: clock }, slug, original.request_id), 'conflict');
    assert.equal((await db.query('SELECT FROM issued_sticker_labels')).rowCount, 1);
  });
}

test('L2-1: an unknown gym cannot create a gym or label', async () => {
  statusOnly(await issueStickerLabel(options, 'missing', randomUUID()), 'unknown_gym');
  assert.equal((await db.query("SELECT FROM gyms WHERE slug = 'missing'")).rowCount, 0);
  assert.equal((await db.query('SELECT FROM issued_sticker_labels')).rowCount, 0);
});

test('L2-1: reject malformed request IDs before issuing', async () => {
  for (const id of [null, [randomUUID()], 'not-a-uuid', randomUUID().replaceAll('-', ''), `${randomUUID()} `]) {
    statusOnly(await issueStickerLabel(options, gym, id), 'invalid_request');
  }
  assert.equal((await db.query('SELECT FROM issued_sticker_labels')).rowCount, 0);
});

// Hold both pools at the first write or behind the other issuer, not just in Promise.all.
async function race(ids: string[], secondGym = gym) {
  const gate = new pg.Client(config);
  await gate.connect();
  let pending: Promise<PromiseSettledResult<Result>[]> | undefined;
  try {
    await gate.query('BEGIN; LOCK issued_sticker_labels IN SHARE MODE');
    pending = Promise.allSettled(ids.map((id, i) => i % 2
      ? issueStickerLabel({ db: peer, now }, secondGym, id)
      : issueStickerLabel(options, gym, id)));
    const deadline = Date.now() + 5000;
    while ((await gate.query('SELECT DISTINCT pid FROM pg_locks WHERE NOT granted')).rowCount !== 2) {
      assert.ok(Date.now() < deadline, 'both issuers must overlap in PostgreSQL');
      await delay(10);
    }
  } finally {
    await gate.end();
    await pending;
  }
  return (await pending).map(result => {
    assert.equal(result.status, 'fulfilled');
    return result.value;
  });
}

test('L2-2: two pools racing one request return one identical label', async () => {
  const id = randomUUID();
  const [a, b] = await race([id, id]);
  assert.equal(a.status, 'issued');
  assert.ok(isDeepStrictEqual(a, b));
  assert.equal((await db.query('SELECT FROM issued_sticker_labels')).rowCount, 1);
});

test('L2-2: two gyms racing one request return no label to the loser', async () => {
  const id = randomUUID();
  const results = await race([id, id], other);
  const winner = results.findIndex(r => r.status === 'issued');
  assert.ok(winner >= 0);
  statusOnly(results[1 - winner], 'conflict');
  const { rows } = await db.query('SELECT slug FROM issued_sticker_labels JOIN gyms ON gym_id = id');
  assert.deepEqual(rows, [{ slug: [gym, other][winner] }]);
});

test('L2-2: two pools racing distinct requests fill markers 0 through 49 exactly once', async () => {
  const ids = Array.from({ length: 50 }, () => randomUUID());
  const results = await race(ids);
  const markers = results.map(r => { assert.equal(r.status, 'issued'); return r.markerId; });
  assert.deepEqual(markers.toSorted((a, b) => a - b), [...ids.keys()]);
  const { rows } = await db.query('SELECT request_id, marker_id, qr_code FROM issued_sticker_labels');
  assert.equal(rows.length, 50);
  assert.equal(new Set(rows.map(r => r.qr_code)).size, 50);
  for (const row of rows) {
    const result = results[ids.indexOf(row.request_id)];
    assert.ok(result?.status === 'issued' && result.markerId === row.marker_id && result.qrCode === row.qr_code);
  }
  statusOnly(await issueStickerLabel(options, gym, randomUUID()), 'exhausted');
  assert.ok(isDeepStrictEqual(await issueStickerLabel(options, gym, ids[0]), results[0]));
});

test('L2-2: the 51st request is exhausted but a retry keeps its marker and code', async () => {
  const original = await seed(50);
  statusOnly(await issueStickerLabel(options, gym, randomUUID()), 'exhausted');
  const retry = await issueStickerLabel(options, gym, original.request_id);
  assert.equal(retry.status, 'issued');
  assert.ok(retry.markerId === original.marker_id && retry.qrCode === original.qr_code);
  assert.equal((await db.query('SELECT FROM issued_sticker_labels')).rowCount, 50);
});

test('L2-2: a foreign request ID still conflicts when the gym is full', async () => {
  await seed(50);
  const otherRequest = await seed(1, other);
  statusOnly(await issueStickerLabel(options, gym, otherRequest.request_id), 'conflict');
});

test('L2-2: another gym and the next Seoul day can both reuse marker zero', async () => {
  await seed(50);
  for (const [slug, clock] of [[other, now], [gym, midnight]] as const) {
    const result = await issueStickerLabel({ db, now: clock }, slug, randomUUID());
    assert.equal(result.status, 'issued');
    assert.equal(result.markerId, 0);
  }
  const { rows } = await db.query(`SELECT issued_on::text FROM issued_sticker_labels WHERE marker_id = 0 ORDER BY 1`);
  assert.deepEqual(rows.map(row => row.issued_on), ['2026-12-13', '2026-12-13', '2026-12-14']);
});

test('L2-3: the scan code is 16 random bytes in lowercase hex, independent of the UUID', async () => {
  const id = randomUUID();
  const result = await issueStickerLabel(options, gym, id);
  assert.ok(result.status === 'issued' && /^[a-f0-9]{32}$/.test(result.qrCode));
  assert.ok(result.qrCode !== id.replaceAll('-', ''));
  const bytes = randomBytes(16);
  const injected = await issueStickerLabel({ ...options, randomBytes: size => {
    assert.equal(size, 16);
    return bytes;
  } }, gym, randomUUID());
  assert.ok(injected.status === 'issued' && injected.qrCode === bytes.toString('hex'));
});

test('L2-3: a global QR collision never returns or overwrites another label', async () => {
  const original = await seed();
  let draws = 0;
  const collision = () => {
    assert.equal(++draws, 1);
    return Buffer.from(original.qr_code, 'hex');
  };
  const id = randomUUID();
  statusOnly(await issueStickerLabel({ db, now: midnight, randomBytes: collision }, other, id), 'conflict');
  assert.equal(draws, 1);
  const { rows } = await db.query('SELECT request_id, qr_code = $1 AS matched FROM issued_sticker_labels', [original.qr_code]);
  assert.deepEqual(rows, [{ request_id: original.request_id, matched: true }]);
  assert.equal((await issueStickerLabel({ db, now: midnight }, other, id)).status, 'issued');
});

test('L2-3: a SQL error rolls back and returns the usable connection to a one-slot pool', async () => {
  const pid = async () => (await peer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  const before = await pid();
  const gate = await db.connect();
  try {
    await gate.query('BEGIN; LOCK issued_sticker_labels IN ACCESS EXCLUSIVE MODE');
    await peer.query("SET lock_timeout = '100ms'");
    await assert.rejects(issueStickerLabel({ db: peer, now }, gym, randomUUID()), { code: '55P03' });
    assert.equal(peer.idleCount, 1);
    assert.equal(await pid(), before);
  } finally {
    gate.release(true);
    await peer.query('RESET lock_timeout');
  }
  assert.equal((await db.query('SELECT FROM issued_sticker_labels')).rowCount, 0);
  assert.equal((await issueStickerLabel({ db: peer, now }, gym, randomUUID())).status, 'issued');
});
