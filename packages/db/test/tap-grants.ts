import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MigrationFixture } from './support/migration.ts';

const hash = 'ab'.repeat(32);
const other = 'cd'.repeat(32);
const id = '019535d9-3df7-79fb-b466-fa907fa17fa0';
const insert = 'INSERT INTO tap_grants (token_hash) VALUES ($1) RETURNING id';
const explicit = 'INSERT INTO tap_grants (id, token_hash) VALUES ($1, $2)';
const duplicate = { code: '23505', constraint: 'tap_grants_token_hash_unique' };

export function testTapGrants({ freshDatabase, journalLength, DEPLOYED_REGISTRATION }: MigrationFixture) {
  async function install(t: TestContext, name: string, max?: number) {
    const db = await freshDatabase(t, 'grants_' + name, 0, max);
    await db.apply();
    return db;
  }

  for (const prefix of [0, 7]) {
    test(`B1: apply after ${prefix} migrations and rerun preserve grants and claims`, async t => {
      const { run, apply } = await freshDatabase(t, 'grants_apply_' + prefix, prefix);
      const register = (code: string) => run(DEPLOYED_REGISTRATION,
        ['theclimb-seongsu', '2026-12-24T00:00:00Z', code, 'legacy']);
      const claims = async () => (await run('SELECT * FROM sticker_claims ORDER BY code')).rows;
      if (prefix) assert.equal((await register('A1')).rows[0].claimed, true);
      const original = prefix ? await claims() : [];
      await apply();
      const history = async () => (await run('SELECT * FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
      const before = await history();
      assert.ok(before.length > 7);
      assert.equal(before.length, journalLength);
      assert.deepEqual(await claims(), original);
      assert.equal((await run('SELECT FROM tap_grants')).rowCount, 0);
      await run(explicit, [id, hash]);
      await apply();
      assert.deepEqual(await history(), before);
      assert.deepEqual(await claims(), original);
      assert.deepEqual((await run('SELECT * FROM tap_grants')).rows, [{ id, token_hash: hash }]);
      assert.equal((await register('A2')).rows[0].claimed, true);
    });
  }

  test('B1: the database generates a UUIDv7 distinct from the digest', async t => {
    const { run, hasColumn } = await install(t, 'default');
    await hasColumn('tap_grants', 'id');
    const { rows: [row] } = await run(insert, [hash]);
    assert.match(row.id, /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert.deepEqual((await run('SELECT * FROM tap_grants')).rows, [{ id: row.id, token_hash: hash }]);
  });

  test('B1: different digests cannot share a grant ID', async t => {
    const { run } = await install(t, 'pk');
    await assert.doesNotReject(run(explicit, [id, hash]));
    await assert.rejects(run(explicit, [id, other]), { code: '23505', constraint: 'tap_grants_pkey' });
    await assert.rejects(run(explicit, [null, other]), { code: '23502', column: 'id' });
    await run(insert, [other]);
  });

  for (const bad of [id.replace('-79fb', '-49fb'), id.replace('-b466', '-0466')]) {
    test(`B1: reject ${bad.includes('-49fb') ? 'UUIDv4' : 'nonstandard UUID variant'}`, async t => {
      const { run } = await install(t, 'variant_' + bad[14]);
      await assert.rejects(run(explicit, [bad, hash]), { code: '23514', constraint: 'tap_grants_uuidv7_check' });
    });
  }

  test('B1: a grant requires a digest', async t => {
    const { run } = await install(t, 'required');
    await assert.rejects(run(insert, [null]), { code: '23502', column: 'token_hash' });
  });

  test('B1: only lowercase 64-digit hexadecimal digests are stored', async t => {
    const { run } = await install(t, 'format');
    for (const bad of ['', hash.slice(1), hash + 'a', hash.toUpperCase(), 'g'.repeat(64), hash + '\n']) {
      await assert.rejects(run(insert, [bad]), { code: '23514', constraint: 'tap_grants_digest_check' });
    }
  });

  test('B1: twenty concurrent inserts of one digest leave one winner', async t => {
    const { pool, run, hasColumn } = await install(t, 'race', 20);
    await hasColumn('tap_grants', 'token_hash');
    const first = await pool.connect();
    try {
      await first.query('BEGIN');
      const { rows: [winner] } = await first.query(insert, [hash]);
      const rivals = Promise.allSettled(Array.from({ length: 19 }, () => run(insert, [hash])));
      // Hold the winner open until all 19 competitors are waiting on this transaction.
      const deadline = Date.now() + 5000;
      while ((await first.query(`SELECT FROM pg_locks WHERE NOT granted
        AND transactionid = pg_current_xact_id()::xid`)).rowCount !== 19) {
        assert.ok(Date.now() < deadline, 'expected 19 concurrent waiters');
        await sleep(20);
      }
      await first.query('COMMIT');
      for (const result of await rivals) {
        assert.equal(result.status, 'rejected');
        assert.equal(result.reason.code, duplicate.code);
        assert.equal(result.reason.constraint, duplicate.constraint);
      }
      assert.deepEqual((await run('SELECT id FROM tap_grants')).rows, [winner]);
    } finally { first.release(true); }
  });

  test('B1: a duplicate rolls back the whole write and releases the digest', async t => {
    const { pool, run } = await install(t, 'rollback');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await assert.doesNotReject(client.query(insert, [hash]));
      await assert.rejects(client.query(insert, [hash]), duplicate);
      await client.query('ROLLBACK');
    } finally { client.release(true); }
    assert.equal((await run('SELECT FROM tap_grants')).rowCount, 0);
    assert.equal((await run(insert, [hash])).rowCount, 1);
  });
}
