import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { loginAttempts } from '../login-attempts.js';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Use npm test for a private PostgreSQL cluster');
const config = { host, port: 5432, database: 'postgres', user: 'fixture', max: 1, connectionTimeoutMillis: 5000 };
const db = new pg.Pool(config);
const peer = new pg.Pool(config);
const start = Date.parse('2026-12-14T00:00:00Z');
let time = start;
const a = loginAttempts(db, () => time);
const b = loginAttempts(peer, () => time);
const attempt = { state: 'test-state', nonce: 'test-nonce', verifier: 'test-verifier', destination: 'clips' } as const;

beforeEach(async () => {
  time = start;
  await db.query('DELETE FROM login_attempts');
});
after(async () => {
  try { await db.query('DELETE FROM login_attempts'); }
  finally { await Promise.all([db.end(), peer.end()]); }
});

test('B2b: reserve stores only a cookie digest and five-minute attempt data', async () => {
  const handle = await a.reserve(attempt);
  assert.ok(handle);
  assert.match(handle, /^[\w-]{43}$/);
  const { rows } = await peer.query('SELECT * FROM login_attempts');
  assert.deepEqual(rows, [{ cookie_hash: createHash('sha256').update(handle).digest('hex'),
    ...attempt, expires_at: new Date(start + 300_000) }]);
  const fresh = await b.reserve(attempt);
  assert.ok(fresh && fresh !== handle);
  assert.equal(db.idleCount, 1);
  assert.equal(peer.idleCount, 1);
});

async function seed(count: number) {
  await db.query(`INSERT INTO login_attempts (cookie_hash, state, nonce, verifier, destination, expires_at)
    SELECT lpad(n::text, 64, '0'), 'seed', 'nonce', 'verifier', 'checkin', $2 FROM generate_series(1, $1::int) n`,
    [count, new Date(start + 300_000)]);
}

test('B2b: availability checks neither reserve nor consume a slot', async () => {
  await seed(255);
  assert.equal(await a.canStart(), true);
  assert.equal(await b.canStart(), true);
  assert.ok(await a.reserve(attempt));
  assert.equal(await b.canStart(), false);
  time += 299_999;
  assert.equal(await a.canStart(), false);
  time++;
  assert.equal(await b.canStart(), true);
  assert.equal((await db.query('SELECT FROM login_attempts')).rowCount, 256);
});

// Prove the requests overlap inside PostgreSQL before moving the clock or releasing the lock.
async function blocked<T>(lock: string, run: () => Promise<T>[], advance = 0) {
  const gate = new pg.Client(config);
  await gate.connect();
  let pending: Promise<PromiseSettledResult<T>[]> | undefined;
  try {
    await gate.query('BEGIN');
    await gate.query(lock);
    const requests = run();
    pending = Promise.allSettled(requests);
    const deadline = Date.now() + 5000;
    while ((await gate.query(`SELECT DISTINCT pid FROM pg_locks
      WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`)).rowCount !== requests.length) {
      assert.ok(Date.now() < deadline, 'all requests must be waiting on locks');
      await delay(10);
    }
    time += advance;
  } finally {
    await gate.end();
    await pending;
  }
  return (await pending).map(result => {
    assert.equal(result.status, 'fulfilled');
    return result.value;
  });
}

test('B2b: two servers compete for one remaining slot', async () => {
  await seed(255);
  const handles = await blocked('LOCK login_attempts IN SHARE MODE', () => [a.reserve(attempt), b.reserve(attempt)]);
  assert.equal(handles.filter(Boolean).length, 1);
  assert.ok(handles.includes(undefined));
  assert.equal((await db.query('SELECT FROM login_attempts')).rowCount, 256);
  assert.equal(await b.reserve(attempt), undefined);
  assert.equal(peer.idleCount, 1);
});

test('B2b: a failed insert rolls back and returns the connection for reuse', async () => {
  const pid = async () => (await db.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  const before = await pid();
  await seed(1);
  time += 300_000;
  await assert.rejects(a.reserve({ ...attempt, verifier: '' }), { code: '23514' });
  assert.equal(db.idleCount, 1);
  assert.equal(await pid(), before);
  assert.equal((await peer.query('SELECT FROM login_attempts')).rowCount, 1);
  assert.ok(await a.reserve(attempt));
  assert.equal(await b.canStart(), true);
});

test('B2b: availability uses time after a lock wait', async () => {
  await seed(256);
  const [available] = await blocked('LOCK login_attempts IN ACCESS EXCLUSIVE MODE', () => [b.canStart()], 300_000);
  assert.equal(available, true);
  assert.equal(peer.idleCount, 1);
});

test('B2b: reserve prunes only expired attempts and starts five minutes after waiting', async () => {
  await seed(255);
  time++;
  assert.ok(await a.reserve({ ...attempt, destination: 'checkin' }));
  const [handle] = await blocked('LOCK login_attempts IN SHARE MODE', () => [b.reserve(attempt)], 299_999);
  assert.ok(handle);
  const { rows } = await db.query('SELECT destination, expires_at FROM login_attempts ORDER BY expires_at');
  assert.deepEqual(rows, [
    { destination: 'checkin', expires_at: new Date(start + 300_001) },
    { destination: 'clips', expires_at: new Date(start + 600_000) },
  ]);
});

test('B2b: a different cookie cannot retrieve the attempt on the other server', async () => {
  const handle = await a.reserve(attempt);
  assert.ok(handle);
  time += 299_999;
  assert.equal(await b.consume([`${handle}x`], [attempt.state]), undefined);
  assert.deepEqual(await b.consume([handle], [attempt.state]), attempt);
});

test('B2b: mismatched state leaves the original callback usable', async () => {
  const handle = await a.reserve(attempt);
  assert.ok(handle);
  assert.equal(await b.consume([handle], [attempt.state.toUpperCase()]), undefined);
  assert.equal(await b.consume([handle], [`${attempt.state}\0`]), undefined);
  assert.deepEqual(await a.consume([handle], [attempt.state]), attempt);
});

for (const field of ['cookie', 'state']) {
  test(`B2b: require exactly one ${field}`, async () => {
    const handle = await a.reserve(attempt);
    assert.ok(handle);
    for (const count of [2, 0]) {
      const handles = Array<string>(field === 'cookie' ? count : 1).fill(handle);
      const states = Array<string>(field === 'state' ? count : 1).fill(attempt.state);
      assert.equal(await b.consume(handles, states), undefined);
    }
    assert.deepEqual(await b.consume([handle], [attempt.state]), attempt);
  });
}

test('B2b: concurrent callbacks consume only the matching attempt once', async () => {
  const handle = await a.reserve(attempt);
  const other = await b.reserve({ ...attempt, destination: 'checkin' });
  assert.ok(handle && other);
  const results = await blocked('LOCK login_attempts IN ACCESS EXCLUSIVE MODE',
    () => [a.consume([handle], [attempt.state]), b.consume([handle], [attempt.state])]);
  assert.deepEqual(results.filter(Boolean), [attempt]);
  assert.ok(results.includes(undefined));
  assert.equal(db.idleCount, 1);
  assert.equal(peer.idleCount, 1);
  assert.equal((await peer.query('SELECT FROM login_attempts')).rowCount, 1);
  assert.equal(await a.consume([handle], [attempt.state]), undefined);
  assert.deepEqual(await a.consume([other], [attempt.state]), { ...attempt, destination: 'checkin' });
});

for (const [kind, lock] of [
  ['row', 'SELECT FROM login_attempts FOR UPDATE'],
  ['table', 'LOCK login_attempts IN SHARE MODE'],
]) {
  test(`B2b: a callback expiring at the ${kind} lock boundary cannot consume`, async () => {
    const handle = await a.reserve(attempt);
    assert.ok(handle);
    time += 299_999;
    const results = await blocked(lock, () => [b.consume([handle], [attempt.state])], 1);
    assert.deepEqual(results, [undefined]);
    assert.equal((await db.query('SELECT FROM login_attempts')).rowCount, 1);
    assert.equal(peer.idleCount, 1);
  });
}
