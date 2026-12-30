import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { MigrationFixture } from './support/migration.ts';

const member = '019535d9-3df7-79fb-b466-fa907fa17f9e';
const other = '019535d9-3df7-79fb-b466-fa907fa17f9f';
const device = '019535d9-3df7-79fb-b466-fa907fa17fa0';
const hash = 'ab'.repeat(32);
const second = 'cd'.repeat(32);
const start = new Date('2026-12-24T00:00:00Z');
const used = new Date('2026-12-24T00:01:00Z');
const end = new Date('2026-12-24T00:02:00Z');
const insert = `INSERT INTO device_sessions (user_id, credential_hash, authenticated_at, last_used_at)
  VALUES ($1, $2, $3, $4) RETURNING *`;
const explicit = `INSERT INTO device_sessions (user_id, credential_hash, authenticated_at, last_used_at, id, revoked_at)
  VALUES ($1, $2, $3, $4, $5, $6)`;
const valid: (string | Date | null)[] = [member, hash, start, used, device, end];
const link = 'INSERT INTO device_session_links (token_hash, user_id, device_session_id) VALUES ($1, $2, $3)';

export function testDeviceSessions({ freshDatabase, journalLength }: MigrationFixture) {
  async function install(t: TestContext, name: string, prefix = 0) {
    const db = await freshDatabase(t, 'devices_' + name, prefix);
    await db.apply();
    await db.run('INSERT INTO users (id) VALUES ($1), ($2)', [member, other]);
    return db;
  }

  for (const prefix of [0, 6]) {
    test(`A1: apply after ${prefix} migrations and rerun without changing history`, async t => {
      const { run, apply, hasColumn } = await install(t, 'apply_' + prefix, prefix);
      const history = async () => (await run('SELECT * FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
      const before = await history();
      assert.ok(before.length > 6);
      assert.equal(before.length, journalLength);
      await hasColumn('device_session_links', 'device_session_id');
      await run(explicit, valid);
      await apply();
      assert.deepEqual(await history(), before);
      assert.deepEqual((await run('SELECT * FROM device_sessions')).rows, [{
        id: device, user_id: member, credential_hash: hash, authenticated_at: start, last_used_at: used, revoked_at: end,
        pending_credential_hash: null, pending_token_hash: null, rotation_nonce: null,
      }]);
    });
  }

  const candidate = ['12'.repeat(32), '34'.repeat(32), '56'.repeat(32)];
  const update = `UPDATE device_sessions SET pending_credential_hash = $1, pending_token_hash = $2,
    rotation_nonce = $3 WHERE credential_hash = $4`;
  const previousCount = 9;

  test('A3B: upgrade keeps the current login and rerun preserves its pending rotation', async t => {
    const { run, apply } = await freshDatabase(t, 'rotation_upgrade', previousCount);
    await run('INSERT INTO users (id) VALUES ($1)', [member]);
    const original = (await run(insert, [member, hash, start, used])).rows[0];
    await run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)', [second, member, end]);
    await run(link, [second, member, original.id]);
    await apply();
    const saved = async () => (await run(`SELECT d.*, s.token_hash, s.expires_at FROM device_sessions d
      JOIN device_session_links l ON d.id = l.device_session_id JOIN sessions s USING (token_hash)`)).rows;
    const current = { ...original, token_hash: second, expires_at: end };
    assert.deepEqual(await saved(), [{ ...current, pending_credential_hash: null, pending_token_hash: null, rotation_nonce: null }]);
    await run(update, [...candidate, hash]);
    const history = async () => (await run('SELECT * FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
    const first = await history();
    assert.equal(first.length, journalLength);
    await apply();
    assert.deepEqual(await history(), first);
    assert.deepEqual(await saved(), [{ ...current, pending_credential_hash: candidate[0],
      pending_token_hash: candidate[1], rotation_nonce: candidate[2] }]);
    await run(update, [null, null, null, hash]);
    assert.deepEqual((await run('SELECT * FROM device_sessions')).rows, [{
      ...original, pending_credential_hash: null, pending_token_hash: null, rotation_nonce: null,
    }]);
  });

  test('A3B: pending fields are complete, lowercase hex and distinct from current credentials', async t => {
    const { run } = await install(t, 'rotation_fields');
    await run(insert, [member, hash, start, used]);
    const reject = (values: (string | null)[]) => assert.rejects(run(update, [...values, hash]),
      { code: '23514', constraint: 'device_sessions_rotation_check' });
    for (const i of candidate.keys()) {
      await reject(candidate.map((value, j) => i === j ? null : value));
      await reject(candidate.map((value, j) => i === j ? value : null));
      for (const bad of ['', hash.slice(1), hash + 'a', hash.toUpperCase(), 'g'.repeat(64), hash + '\n']) {
        await reject(candidate.with(i, bad));
      }
    }
    await reject(candidate.with(0, hash));
    await reject(candidate.with(1, hash));
    await reject(candidate.with(1, candidate[0]));
  });

  for (const [i, column] of ['pending_credential_hash', 'pending_token_hash'].entries()) {
    test(`A3B: two devices cannot reserve the same ${column}`, async t => {
      const { run } = await install(t, 'rotation_unique_' + i);
      await run(insert, [member, hash, start, used]);
      await run(insert, [other, second, start, used]);
      const competing = ['78'.repeat(32), '90'.repeat(32), 'ef'.repeat(32)].with(i, candidate[i]);
      const results = await Promise.allSettled([run(update, [...candidate, hash]), run(update, [...competing, second])]);
      assert.deepEqual(results.map(r => r.status === 'fulfilled' ? r.value.rowCount : r.reason.code).sort(), [1, '23505']);
      assert.equal((await run(`SELECT FROM device_sessions WHERE ${column} = $1`, [candidate[i]])).rowCount, 1);
    });
  }

  test('A3B: a busy device table cancels the migration without partial changes', async t => {
    const { pool, run, apply } = await freshDatabase(t, 'rotation_lock', previousCount);
    const reader = await pool.connect();
    try {
      await reader.query('BEGIN');
      await reader.query('SELECT FROM device_sessions');
      const [result] = await Promise.allSettled([apply()]);
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.cause?.code ?? result.reason.code, '55P03');
    } finally { reader.release(true); }
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, previousCount);
    assert.equal((await run(`SELECT FROM information_schema.columns WHERE table_name = 'device_sessions'
      AND column_name IN ('pending_credential_hash', 'pending_token_hash', 'rotation_nonce')`)).rowCount, 0);
    await apply();
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, journalLength);
  });

  test('A1: device IDs default to UUIDv7 and cannot repeat across members', async t => {
    const { run, hasColumn } = await install(t, 'id');
    await hasColumn('device_sessions', 'id');
    const { rows: [row] } = await run(insert, [member, hash, start, start]);
    assert.match(row.id, /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    await assert.rejects(run(explicit, [other, second, start, start, row.id, null]),
      { code: '23505', constraint: 'device_sessions_pkey' });
  });

  test('A1: reject explicit UUIDv4 and nonstandard UUID variants', async t => {
    const { run } = await install(t, 'version');
    for (const bad of [device.replace('-79fb', '-49fb'), device.replace('-b466', '-0466')]) {
      await assert.rejects(run(explicit, valid.with(4, bad)), { code: '23514' });
    }
  });

  test('A1: require a known member, ID, credential digest and both activity times', async t => {
    const { run } = await install(t, 'required');
    for (const i of [0, 1, 2, 3, 4]) await assert.rejects(run(explicit, valid.with(i, null)), { code: '23502' });
    await assert.rejects(run(explicit, valid.with(0, device)), { code: '23503' });
  });

  test('A1: credentials require unique lowercase SHA-256 digests', async t => {
    const { run } = await install(t, 'digest');
    for (const bad of ['', hash.slice(1), hash + 'a', hash.toUpperCase(), 'g'.repeat(64), hash + '\n']) {
      await assert.rejects(run(explicit, valid.with(1, bad)), { code: '23514' });
    }
    await run(explicit, valid);
    await assert.rejects(run(insert, [other, hash, start, start]), { code: '23505' });
  });

  test('A1: authentication, activity and revocation are finite and ordered', async t => {
    const { run } = await install(t, 'times');
    for (const values of [valid.with(2, '-infinity'), valid.with(3, 'infinity').with(5, null),
      valid.with(5, 'infinity'), valid.with(3, new Date(0)), valid.with(5, start)]) {
      await assert.rejects(run(explicit, values), { code: '23514' });
    }
    await run(explicit, [member, hash, start, start, device, start]);
  });

  test('A1: both linked tables expose a unique key that includes the member', async t => {
    const { run } = await install(t, 'keys');
    const keys = await run(`SELECT pg_get_constraintdef(oid) AS key FROM pg_constraint
      WHERE conrelid IN (to_regclass('public.sessions'), to_regclass('public.device_sessions'))
        AND contype = 'u' AND array_length(conkey, 1) = 2 ORDER BY key`);
    assert.deepEqual(keys.rows, [{ key: 'UNIQUE (id, user_id)' }, { key: 'UNIQUE (token_hash, user_id)' }]);
  });

  test('A1: a short session links once and both sides must belong to the same member', async t => {
    const { run, hasColumn } = await install(t, 'links');
    await hasColumn('device_session_links', 'user_id');
    await run(explicit, valid);
    await run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3), ($4,$5,$3)',
      ['short-a', member, end, 'short-b', other]);
    const fields: (string | null)[] = ['short-a', member, device];
    for (const i of fields.keys()) {
      await assert.rejects(run(link, fields.with(i, null)), { code: '23502' });
    }
    for (const args of [['missing', member, device], ['short-a', member, other],
      ['short-b', member, device], ['short-b', other, device]]) {
      await assert.rejects(run(link, args), { code: '23503' });
    }
    await run(link, ['short-a', member, device]);
    const { rows: [another] } = await run(insert, [member, second, start, start]);
    await assert.rejects(run(link, ['short-a', member, another.id]), { code: '23505' });
  });

  test('A1: revoking one browser preserves the other browser and its short session', async t => {
    const { run, hasColumn } = await install(t, 'browsers');
    await hasColumn('device_sessions', 'revoked_at');
    for (const [token, digest] of [['first', hash], ['second', second]]) {
      const { rows: [row] } = await run(insert, [member, digest, start, start]);
      await run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)', [token, member, end]);
      await run(link, [token, member, row.id]);
    }
    await run('UPDATE device_sessions SET last_used_at = $1, revoked_at = $2 WHERE credential_hash = $3', [used, end, hash]);
    const result = await run(`SELECT token_hash, authenticated_at, last_used_at, revoked_at FROM device_sessions d
      JOIN device_session_links l ON d.id = l.device_session_id ORDER BY token_hash`);
    assert.deepEqual(result.rows, [
      { token_hash: 'first', authenticated_at: start, last_used_at: used, revoked_at: end },
      { token_hash: 'second', authenticated_at: start, last_used_at: start, revoked_at: null },
    ]);
  });

  for (const table of ['users', 'sessions']) {
    test(`A1: migration waits for ${table}, times out and rolls back`, async t => {
      const { pool, run, waiting, apply } = await freshDatabase(t, 'devices_lock_' + table, 6);
      const holder = await pool.connect();
      const signup = table === 'users';
      try {
        await holder.query('BEGIN');
        await holder.query(signup ? 'LOCK users IN ROW EXCLUSIVE MODE' : 'SELECT FROM sessions');
        const migration = Promise.allSettled([apply()]);
        await waiting(signup ? 'ShareRowExclusiveLock' : 'AccessExclusiveLock', table);
        if (signup) {
          // A pending signup must not queue session reads behind the migration.
          await assert.doesNotReject(holder.query('LOCK sessions IN ACCESS SHARE MODE NOWAIT'));
        }
        const [result] = await migration;
        assert.equal(result.status, 'rejected');
        assert.equal(result.reason.cause?.code ?? result.reason.code, '55P03');
      } finally { holder.release(true); }
      const history = async () => (await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount;
      assert.equal(await history(), 6);
      const tables = await run(`SELECT to_regclass('device_sessions') AS devices,
        to_regclass('device_session_links') AS links`);
      assert.deepEqual(tables.rows, [{ devices: null, links: null }]);
      await apply();
      assert.equal(await history(), journalLength);
    });
  }
}
