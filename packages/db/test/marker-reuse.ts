import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MigrationFixture } from './support/migration.ts';

const rotations = ['0001110010101011', '1110001011001001', '1101010100111000', '1001001101000111'];
const pattern = rotations[0];
const other = '0001110010101010';
const start = '2027-08-31 00:15:00+09';
const conflict = { code: '23P01', constraint: 'sticker_issuances_marker_reuse' };
const insert = `INSERT INTO sticker_issuances (tap_grant_id, user_id, gym_id, issued_at, marker_bits, dictionary_version)
  VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`;

export function testMarkerReuse({ freshDatabase, journalLength, DEPLOYED_REGISTRATION }: MigrationFixture) {
  async function setup(t: TestContext, name: string, prefix = 0) {
    const db = await freshDatabase(t, 'marker_' + name, prefix, 20);
    if (!prefix) {
      await db.apply();
      // Q18 is restricted to a new, empty fixture. Never change an indexed function on existing rows.
      await db.run(`CREATE OR REPLACE FUNCTION marker_reuse_period() RETURNS interval
        LANGUAGE sql IMMUTABLE RETURN interval '6 months'`);
    }
    const { run } = db;
    const members = (await run('INSERT INTO users (id) SELECT uuidv7() FROM generate_series(1,20) RETURNING id')).rows;
    const grants = (await run(`INSERT INTO tap_grants (token_hash)
      SELECT lpad(i::text, 64, '0') FROM generate_series(1,20) i RETURNING id`)).rows;
    const gym = (await run("SELECT id FROM gyms WHERE slug = 'theclimb-seongsu'")).rows[0].id;
    const args = (i: number, bits = pattern, at = start, version = 'v1') =>
      [grants[i].id, members[i].id, gym, at, bits, version];
    return { ...db, args };
  }

  test('B3: upgrade from 0008 and rerun preserve QR claims without assigning patterns', async t => {
    const { run, apply } = await setup(t, 'upgrade', 9);
    const legacy = ['theclimb-seongsu', start, 'a'.repeat(32), 'legacy'];
    assert.equal((await run(DEPLOYED_REGISTRATION, legacy)).rows[0].claimed, true);
    await apply();
    const history = async () => (await run('SELECT * FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
    const first = await history();
    assert.ok(first.length > 9);
    assert.equal(first.length, journalLength);
    await apply();
    assert.deepEqual(await history(), first);
    assert.equal((await run(DEPLOYED_REGISTRATION, legacy)).rows[0].claimed, false);
    assert.equal((await run('SELECT FROM sticker_issuances')).rowCount, 0);
  });

  test('B3: unknown historical patterns stop migration without rewriting the ledger', async t => {
    const { run, args, apply } = await setup(t, 'unknown', 9);
    const old = await run(`INSERT INTO sticker_issuances (tap_grant_id, user_id, gym_id, issued_at)
      VALUES ($1,$2,$3,$4) RETURNING *`, args(0).slice(0, 4));
    const [result] = await Promise.allSettled([apply()]);
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason.cause?.code ?? result.reason.code, '23502');
    assert.deepEqual((await run('SELECT * FROM sticker_issuances')).rows, old.rows);
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, 9);
  });

  test('B3: a busy ledger cancels the migration and permits a clean retry', async t => {
    const { pool, run, apply } = await freshDatabase(t, 'marker_lock', 9);
    const reader = await pool.connect();
    try {
      await reader.query('BEGIN');
      await reader.query('SELECT FROM sticker_issuances');
      const [result] = await Promise.allSettled([apply()]);
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.cause?.code ?? result.reason.code, '55P03');
    } finally { reader.release(true); }
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, 9);
    await apply();
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, journalLength);
  });

  test('B3: require a dictionary version and a nonempty square binary grid', async t => {
    const { run, args } = await setup(t, 'invalid');
    for (const i of [4, 5]) await assert.rejects(run(insert, args(0).with(i, null)), { code: '23502' });
    for (const [i, bad] of ['', pattern.slice(1), '0'.repeat(15) + '2', '0'.repeat(15) + '\n'].entries()) {
      await t.test('invalid grid ' + i, () =>
        assert.rejects(run(insert, args(i, bad)), { code: '23514', constraint: 'sticker_issuances_grid_check' }));
    }
    await assert.rejects(run(insert, args(4, pattern, start, '  ')), { code: '23514' });
  });

  for (const [name, from, until] of [
    ['leap month end', start, '2028-02-29 00:15:00+09'],
    ['leap day', '2028-02-29 12:34:56+09', '2028-08-29 12:34:56+09'],
    ['ordinary month end', '2028-08-31 12:00:00+09', '2029-02-28 12:00:00+09'],
  ]) {
    test('B3: six Seoul calendar months from ' + name, async t => {
      const { run, args } = await setup(t, name.replaceAll(' ', '_'));
      await assert.doesNotReject(run(insert, args(0, pattern, from)));
      const before = insert.replace('$4', "($4::timestamptz - interval '1 microsecond')");
      await assert.rejects(run(before, args(1, pattern, until)), conflict);
      await assert.doesNotReject(run(insert, args(1, pattern, until)));
      await assert.rejects(run(insert, args(2, pattern, until)), conflict);
    });
  }

  test('B3: rotations collide across dictionaries but gyms and distinct grids stay independent', async t => {
    const { run, args } = await setup(t, 'rotation');
    await assert.doesNotReject(run(insert, args(0)));
    for (const [i, bits] of rotations.entries()) {
      await t.test('rotation ' + i * 90, () => assert.rejects(run(insert, args(i + 4, bits, start, 'v2')), conflict));
    }
    const venue = (await run("INSERT INTO gyms (slug) VALUES ('other') RETURNING id")).rows[0].id;
    await assert.doesNotReject(run(insert, args(1).with(2, venue)));
    await run(insert, args(2, other));
    await run(insert, args(3, pattern.padStart(25, '0')));
    await assert.rejects(run(insert, args(8, pattern, '2027-08-30 23:00:00+09')), conflict);
  });

  test('B3: reissue retains both patterns and exhaustion never frees either early', async t => {
    const { run, args } = await setup(t, 'reissue');
    await assert.doesNotReject(run(insert, args(0)));
    await run('UPDATE sticker_issuances SET ended_at = issued_at');
    const sameMember = args(1).with(1, args(0)[1]);
    await assert.rejects(run(insert, sameMember), conflict);
    await run(insert, sameMember.with(4, other));
    for (const bits of [pattern, other]) await assert.rejects(run(insert, args(2, bits)), conflict);
    assert.deepEqual((await run(`SELECT marker_bits, ended_at IS NULL AS active FROM sticker_issuances
      ORDER BY active`)).rows, [{ marker_bits: pattern, active: false }, { marker_bits: other, active: true }]);
  });

  test('B3: ending an issuance cannot erase or move its reservation', async t => {
    const { run, args } = await setup(t, 'history');
    await assert.doesNotReject(run(insert, args(0)));
    await run('UPDATE sticker_issuances SET ended_at = issued_at');
    await run("INSERT INTO gyms (slug) VALUES ('other')");
    for (const change of ["id = uuidv7()", "user_id = (SELECT id FROM users WHERE id <> user_id LIMIT 1)",
      "tap_grant_id = (SELECT id FROM tap_grants WHERE id <> tap_grant_id LIMIT 1)",
      "marker_bits = '" + other + "'", "issued_at = issued_at - interval '1 year'",
      "gym_id = (SELECT id FROM gyms WHERE slug = 'other')", "dictionary_version = 'v2'"]) {
      await t.test(change.split(' ')[0], () => assert.rejects(run('UPDATE sticker_issuances SET ' + change), { code: '23514' }));
    }
    await assert.rejects(run('DELETE FROM sticker_issuances'), { code: '23514' });
  });

  for (const [i, at] of ['2028-02-29 00:15:00+09', '2028-08-31 00:14:59.999999+09'].entries()) {
    test('B3: default migration protects a full year at ' + at, async t => {
      const { run, args, apply } = await setup(t, 'default' + i, 9);
      await apply();
      await run(insert, args(0));
      await run('UPDATE sticker_issuances SET ended_at = issued_at');
      await assert.rejects(run(insert, args(1, rotations[1], at, 'v2')), conflict);
      await run(insert, args(2, pattern, '2028-08-31 00:15:00+09'));
    });
  }

  for (const finish of ['COMMIT', 'ROLLBACK']) {
    test('B3: concurrent reservations after ' + finish, async t => {
      const { run, pool, args } = await setup(t, finish.toLowerCase());
      const first = await pool.connect();
      try {
        await first.query('BEGIN');
        await assert.doesNotReject(first.query(insert, args(0)));
        const count = finish === 'COMMIT' ? 19 : 1;
        const rivals = Promise.allSettled(Array.from({ length: count }, (_, i) =>
          run(insert, args(i + 1, rotations[i % 4], start, 'v2'))));
        const deadline = Date.now() + 5000;
        while ((await first.query(`SELECT FROM pg_locks WHERE NOT granted
          AND transactionid = pg_current_xact_id()::xid`)).rowCount !== count) {
          assert.ok(Date.now() < deadline, 'expected concurrent waiters on the first reservation');
          await sleep(20);
        }
        await first.query(finish);
        for (const result of await rivals) {
          if (finish === 'ROLLBACK') assert.equal(result.status, 'fulfilled');
          else {
            assert.equal(result.status, 'rejected');
            assert.equal(result.reason.code, conflict.code);
            assert.equal(result.reason.constraint, conflict.constraint);
          }
        }
        const winner = finish === 'COMMIT' ? 0 : 1;
        assert.deepEqual((await run('SELECT user_id FROM sticker_issuances')).rows, [{ user_id: args(winner)[1] }]);
      } finally { first.release(true); }
    });
  }

  test('B3: upgrade from 0009_session_rotation installs and enforces marker exclusion on rerun', async t => {
    const { run, args, apply } = await setup(t, 'rotation_upgrade', 10);
    const state = async () => (await run(`SELECT (SELECT count(*)::int FROM drizzle.__drizzle_migrations) AS entries,
      EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'sticker_issuances'::regclass
        AND conname = 'sticker_issuances_marker_reuse' AND contype = 'x') AS installed`)).rows[0];
    assert.deepEqual(await state(), { entries: 10, installed: false });
    await apply();
    assert.deepEqual(await state(), { entries: journalLength, installed: true });
    await run(insert, args(0));
    await apply();
    assert.deepEqual(await state(), { entries: journalLength, installed: true });
    await assert.rejects(run(insert, args(1, rotations[1], start, 'v2')), conflict);
  });
}
