import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MigrationFixture } from './support/migration.ts';

const before = '2028-02-29T14:59:59.999Z';
const midnight = '2028-02-29T15:00:00Z';
const issue = `INSERT INTO sticker_issuances (tap_grant_id, user_id, gym_id, issued_at, marker_bits, dictionary_version)
  VALUES ($1, $2, $3, $4, $5, 'b2') RETURNING id, issued_on::text`;
const explicit = `INSERT INTO sticker_issuances (tap_grant_id, user_id, gym_id, issued_at, marker_bits, dictionary_version, id, ended_at)
  VALUES ($1,$2,$3,$4,$5,'b2',$6,$7)`;
const explicitJob = 'INSERT INTO print_jobs (id, issuance_id) VALUES ($1,$2)';
const job = 'INSERT INTO print_jobs (issuance_id) VALUES ($1) RETURNING id';
const uuid7 = /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function testIssuanceLedger({ freshDatabase, journalLength, DEPLOYED_REGISTRATION }: MigrationFixture) {
  for (const prefix of [0, 8]) {
    test(`B2: apply after ${prefix} migrations and rerun without inferring issuance from QR`, async t => {
      const { run, apply } = await freshDatabase(t, 'ledger_apply_' + prefix, prefix);
      const legacy = async () => (await run(`SELECT to_jsonb(l) AS label, to_jsonb(c) AS claim, to_jsonb(g) AS grant
        FROM issued_sticker_labels l JOIN sticker_claims c ON c.code = l.qr_code CROSS JOIN tap_grants g`)).rows;
      if (prefix) {
        await run(`INSERT INTO issued_sticker_labels (request_id, gym_id, issued_at, marker_id, qr_code)
          SELECT uuidv7(), id, $1, 1, repeat('a', 32) FROM gyms WHERE slug = 'theclimb-seongsu'`, [before]);
        await run(DEPLOYED_REGISTRATION, ['theclimb-seongsu', before, 'a'.repeat(32), 'legacy']);
        await run("INSERT INTO tap_grants (token_hash) VALUES (repeat('b', 64))");
      }
      const original = prefix ? await legacy() : [];
      assert.equal(original.length, prefix ? 1 : 0);
      await apply();
      const history = async () => (await run('SELECT * FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
      const first = await history();
      assert.ok(first.length > 8);
      assert.equal(first.length, journalLength);
      await apply();
      assert.deepEqual(await history(), first);
      assert.deepEqual(await legacy(), original);
      assert.equal((await run('SELECT FROM sticker_issuances UNION ALL SELECT FROM print_jobs')).rowCount, 0);
    });
  }

  async function setup(t: TestContext, name: string, max = 10, prefix = 0) {
    const db = await freshDatabase(t, `ledger_${name}`, prefix, max);
    if (!prefix) await db.apply();
    const { run } = db;
    const { rows: [member, other] } = await run('INSERT INTO users (id) VALUES (uuidv7()), (uuidv7()) RETURNING id');
    const gym = (await run("SELECT id FROM gyms WHERE slug = 'theclimb-seongsu'")).rows[0].id;
    const grants = (await run(`INSERT INTO tap_grants (token_hash)
      SELECT lpad(i::text, 64, '0') FROM generate_series(1, 20) i RETURNING id`)).rows.map(r => r.id);
    const args = (i = 0, user = member.id, venue = gym, at = before) =>
      [grants[i], user, venue, at, '11111' + i.toString(2).padStart(20, '0')];
    return { ...db, args, other: other.id };
  }

  const reprint = 'INSERT INTO print_jobs (issuance_id, reprint_grant_id) VALUES ($1, $2) RETURNING id';

  test('B6: a fresh database keeps request time optional without a default on rerun', async t => {
    const { run, apply } = await freshDatabase(t, 'request_fresh');
    await apply();
    const history = async () => (await run('SELECT * FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
    const applied = await history();
    await apply();
    assert.deepEqual(await history(), applied);
    assert.equal(applied.length, journalLength);
    assert.deepEqual((await run(`SELECT data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'print_jobs' AND column_name = 'requested_at'`)).rows,
      [{ data_type: 'timestamp with time zone', is_nullable: 'YES', column_default: null }]);
  });

  test('B6: upgrading 0012 preserves both jobs and their grants without inventing request times', async t => {
    const { run, args, apply } = await setup(t, 'request_upgrade', 10, 13);
    const issuance = (await run(issue, args())).rows[0].id;
    await run(job, [issuance]);
    await run(reprint, [issuance, args(1)[0]]);
    const jobs = async () => (await run('SELECT * FROM print_jobs ORDER BY id')).rows;
    const grants = async () => (await run('SELECT * FROM print_grant_uses ORDER BY tap_grant_id')).rows;
    const expected = (await jobs()).map(row => ({ ...row, requested_at: null }));
    const reserved = await grants();
    assert.equal(expected.length, 2);
    assert.equal(reserved.length, 2);
    await apply();
    await apply();
    assert.deepEqual(await jobs(), expected);
    assert.deepEqual(await grants(), reserved);
    await assert.rejects(run(job, [issuance]), { code: '23505', constraint: 'print_jobs_issuance_id_unique' });
    for (const { tap_grant_id } of reserved) {
      await assert.rejects(run(reprint, [issuance, tap_grant_id]), { code: '23505' });
    }
  });

  test('B6: old initial and reprint inserts leave request times null', async t => {
    const { run, args } = await setup(t, 'request_legacy');
    const issuance_id = (await run(issue, args())).rows[0].id;
    const reprint_grant_id = args(1)[0];
    const initial = (await run(job, [issuance_id])).rows[0];
    const again = (await run(reprint, [issuance_id, reprint_grant_id])).rows[0];
    assert.deepEqual((await run('SELECT * FROM print_jobs ORDER BY reprint_grant_id NULLS FIRST')).rows, [
      { ...initial, issuance_id, reprint_grant_id: null, requested_at: null },
      { ...again, issuance_id, reprint_grant_id, requested_at: null },
    ]);
  });

  test('B6: initial and reprint jobs round-trip distinct millisecond request times', async t => {
    const { run, args } = await setup(t, 'request_times');
    const first = new Date('2028-02-29T23:59:58.123+09:00');
    const second = new Date('2028-02-29T14:59:58.124Z');
    const issuance = (await run(issue, args(0, undefined, undefined, first.toISOString()))).rows[0].id;
    const grant = args(1)[0];
    await assert.doesNotReject(run(`INSERT INTO print_jobs (issuance_id, reprint_grant_id, requested_at)
      VALUES ($1, NULL, $2), ($1, $3, $4)`, [issuance, first, grant, second]));
    assert.deepEqual((await run(`SELECT reprint_grant_id, requested_at FROM print_jobs
      WHERE issuance_id = $1 ORDER BY reprint_grant_id NULLS FIRST`, [issuance])).rows, [
      { reprint_grant_id: null, requested_at: first },
      { reprint_grant_id: grant, requested_at: second },
    ]);
  });

  test('B6: a busy job table rolls back 0013 and permits a retry', async t => {
    const { pool, run, apply, hasColumn } = await freshDatabase(t, 'request_lock', 13);
    const reader = await pool.connect();
    try {
      await reader.query('BEGIN');
      await reader.query('SELECT FROM print_jobs');
      const [result] = await Promise.allSettled([apply()]);
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.cause?.code ?? result.reason.code, '55P03');
    } finally { reader.release(true); }
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, 13);
    await apply();
    await hasColumn('print_jobs', 'requested_at');
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, journalLength);
  });

  const setEnd = 'UPDATE sticker_issuances SET ended_at = $1 WHERE id = $2 RETURNING ended_at';
  const later = '2028-02-29T15:00:00.000001Z';
  for (const [change, value] of [['clear', null], ['advance', later], ['backdate', before]]) {
    test(`B5: cannot ${change} a recorded end time`, async t => {
      const { run, args } = await setup(t, `end_${change}`);
      const { id } = (await run(issue, args())).rows[0];
      assert.deepEqual((await run(setEnd, [null, id])).rows, [{ ended_at: null }]);
      const closed = [{ ended_at: new Date(midnight) }];
      assert.deepEqual((await run(setEnd, [midnight, id])).rows, closed);
      assert.deepEqual((await run(setEnd, ['2028-03-01T00:00:00+09', id])).rows, closed);
      await assert.rejects(run(setEnd, [value, id]), { code: '23514' });
      assert.deepEqual((await run('SELECT ended_at FROM sticker_issuances')).rows, closed);
    });
  }

  test('B5: upgrading 0011 preserves jobs, reservations and closed and active issuances', async t => {
    const { run, args, other, apply } = await setup(t, 'end_upgrade', 10, 12);
    const old = (await run(issue, args())).rows[0].id;
    await run(job, [old]);
    await run(reprint, [old, args(1)[0]]);
    await run(setEnd, [later, old]);
    const active = (await run(issue, args(2, other))).rows[0].id;
    const records = async () => (await run(`SELECT
      (SELECT jsonb_agg(i ORDER BY id) FROM sticker_issuances i) AS issuances,
      (SELECT jsonb_agg(j ORDER BY id) FROM print_jobs j) AS jobs,
      (SELECT jsonb_agg(g ORDER BY tap_grant_id) FROM print_grant_uses g) AS grants`)).rows;
    const original = await records();
    for (const row of original[0].jobs) row.requested_at = null;
    const history = async () => (await run('SELECT * FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
    const prior = await history();
    assert.equal(prior.length, 12);
    await apply();
    const applied = await history();
    await apply();
    assert.deepEqual(await history(), applied);
    assert.deepEqual(applied.slice(0, 12), prior);
    assert.deepEqual(await records(), original);
    await assert.rejects(run(setEnd, [null, old]), { code: '23514' });
    await assert.rejects(run(setEnd, [midnight, old]), { code: '23514' });
    assert.deepEqual(await records(), original);
    assert.equal((await run(setEnd, [before, active])).rowCount, 1);
    assert.ok(applied.length > 12);
    assert.equal(applied.length, journalLength);
  });

  test('B5: a busy issuance table rolls back the upgrade and permits a retry', async t => {
    const { pool, run, apply } = await freshDatabase(t, 'end_lock', 12);
    const writer = await pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('LOCK sticker_issuances IN ROW EXCLUSIVE MODE');
      const [result] = await Promise.allSettled([apply()]);
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.cause?.code ?? result.reason.code, '55P03');
    } finally { writer.release(true); }
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, 12);
    await apply();
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, journalLength);
  });

  for (const [finish, change, value] of [
    ['COMMIT', 'clear', null], ['COMMIT', 'overwrite', midnight], ['ROLLBACK', 'close', midnight],
  ] as const) {
    test(`B5: concurrent ${change} after ${finish}`, async t => {
      const { pool, run, args, waiting } = await setup(t, `end_wait_${change}`);
      const { id } = (await run(issue, args())).rows[0];
      const first = await pool.connect();
      try {
        await first.query('BEGIN');
        await first.query(setEnd, [before, id]);
        const pending = Promise.allSettled([run(setEnd, [value, id])]);
        await waiting('ShareLock');
        await first.query(finish);
        const [second] = await pending;
        if (finish === 'COMMIT') {
          assert.equal(second.status, 'rejected');
          assert.equal(second.reason.code, '23514');
        } else {
          assert.equal(second.status, 'fulfilled');
          assert.equal(second.value.rowCount, 1);
        }
      } finally { first.release(true); }
      const kept = finish === 'COMMIT' ? before : midnight;
      assert.deepEqual((await run('SELECT ended_at FROM sticker_issuances')).rows, [{ ended_at: new Date(kept) }]);
      await assert.rejects(run(setEnd, [null, id]), { code: '23514' });
    });
  }

  for (const prefix of [0, 11]) {
    test(`B4: apply after ${prefix} migrations and rerun with distinct reprints on one issuance`, async t => {
      const { run, args, apply } = await setup(t, `reprint_${prefix}`, 10, prefix);
      const old = (await run(issue, args())).rows[0].id;
      const first = (await run(job, [old])).rows[0].id;
      await run('UPDATE sticker_issuances SET ended_at = issued_at');
      const current = (await run(issue, args(1))).rows[0].id;
      const initial = (await run(job, [current])).rows[0].id;
      const ledger = async () => (await run('SELECT * FROM sticker_issuances ORDER BY id')).rows;
      const original = await ledger();
      await apply();
      const history = async () => (await run('SELECT * FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
      const applied = await history();
      assert.ok(applied.length > 11, 'missing reprint migration');
      assert.equal(applied.length, journalLength);
      const expected = [
        { id: first, issuance_id: old, reprint_grant_id: null },
        { id: initial, issuance_id: current, reprint_grant_id: null },
      ];
      await assert.doesNotReject(async () => {
        for (const grant of [args(2)[0], args(3)[0]]) {
          const { rows: [{ id }] } = await run(reprint, [current, grant]);
          assert.match(id, uuid7);
          expected.push({ id, issuance_id: current, reprint_grant_id: grant });
        }
      });
      await apply();
      assert.deepEqual(await history(), applied);
      assert.deepEqual(await ledger(), original);
      const jobs = await run('SELECT id, issuance_id, reprint_grant_id FROM print_jobs');
      assert.deepEqual(new Set(jobs.rows), new Set(expected));
      assert.equal(new Set(jobs.rows.map(row => row.id)).size, 4);
      await assert.rejects(run(job, [current]), { code: '23505', constraint: 'print_jobs_issuance_id_unique' });
      await assert.rejects(run(reprint, [current, args(0)[0]]), { code: '23505' });
    });
  }

  test('B4: reprints require an existing grant and issuance and a UUIDv7 job ID', async t => {
    const { run, args } = await setup(t, 'reprint_fk');
    const id = (await run(issue, args())).rows[0].id;
    await run(job, [id]);
    const grant = args(1)[0];
    await assert.rejects(run(reprint, [grant, grant]), { code: '23503' });
    await assert.rejects(run(reprint, [id, id]), { code: '23503', constraint: 'print_jobs_reprint_grant_id_tap_grants_id_fk' });
    for (const bad of [`${id.slice(0, 14)}4${id.slice(15)}`, `${id.slice(0, 19)}0${id.slice(20)}`]) {
      await assert.rejects(run('INSERT INTO print_jobs (id, issuance_id, reprint_grant_id) VALUES ($1,$2,$3)',
        [bad, id, grant]), { code: '23514' });
    }
    await assert.doesNotReject(run(reprint, [id, grant]));
    await assert.rejects(run('INSERT INTO print_grant_uses (tap_grant_id) VALUES ($1)', [id]), { code: '23503' });
  });

  test('B4: a busy job table rolls back the upgrade and permits a retry', async t => {
    const { pool, run, apply } = await freshDatabase(t, 'reprint_lock', 11);
    const reader = await pool.connect();
    try {
      await reader.query('BEGIN');
      await reader.query('SELECT FROM print_jobs');
      const [result] = await Promise.allSettled([apply()]);
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.cause?.code ?? result.reason.code, '55P03');
    } finally { reader.release(true); }
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, 11);
    await apply();
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, journalLength);
  });

  test('B4: an upgraded issuance reserves its grant even before the initial job', async t => {
    const { run, apply, args, other } = await setup(t, 'reserved', 10, 11);
    const pending = (await run(issue, args())).rows[0].id;
    const current = (await run(issue, args(1, other))).rows[0].id;
    await run(job, [current]);
    await apply();
    await apply();
    await assert.rejects(run(reprint, [current, args(0)[0]]), { code: '23505' });
    await assert.doesNotReject(run(job, [pending]));
  });

  test('B4: neither path can reuse the other grant or move a saved job', async t => {
    const { run, args, other } = await setup(t, 'cross');
    const a = (await run(issue, args())).rows[0].id;
    const b = (await run(issue, args(1, other))).rows[0].id;
    for (const id of [a, b]) await run(job, [id]);
    const grant = args(2)[0];
    await run(reprint, [a, grant]);
    for (const id of [a, b]) {
      for (const used of [grant, args(0)[0]]) {
        await t.test(`reuse ${id === a ? 'here' : 'elsewhere'}: ${used === grant ? 'reprint' : 'initial'}`,
          () => assert.rejects(run(reprint, [id, used]), { code: '23505' }));
      }
    }
    await t.test('issue from a reprint grant', () =>
      assert.rejects(run(issue, args(2, other, undefined, midnight)), { code: '23505' }));
    for (const change of ['id = uuidv7()', 'issuance_id = $1', 'reprint_grant_id = $1']) {
      const values = change.startsWith('id') ? [] : [change.startsWith('issuance') ? b : args(3)[0]];
      await t.test(change, () => assert.rejects(run('UPDATE print_jobs SET ' + change +
        ' WHERE reprint_grant_id IS NOT NULL', values), { code: '23514' }));
    }
    await t.test('delete job', () => assert.rejects(run('DELETE FROM print_jobs'), { code: '23514' }));
    await t.test('delete reservation', () => assert.rejects(run('DELETE FROM print_grant_uses'), { code: '23514' }));
    await t.test('move reservation', () => assert.rejects(
      run('UPDATE print_grant_uses SET tap_grant_id = $1', [args(3)[0]]), { code: '23514' }));
  });

  for (const lead of ['initial', 'reprint']) for (const finish of ['COMMIT', 'ROLLBACK']) {
    test(`B4: concurrent grant use after ${lead} ${finish}`, async t => {
      const { run, pool, args, other } = await setup(t, lead + finish, 20);
      const id = (await run(issue, args())).rows[0].id;
      await run(job, [id]);
      const pair = `WITH issued AS (${issue}) INSERT INTO print_jobs (issuance_id) SELECT id FROM issued`;
      const initial: [string, unknown[]] = [pair, args(1, other)];
      const again: [string, unknown[]] = [reprint, [id, args(1)[0]]];
      const first = await pool.connect();
      const count = finish === 'COMMIT' ? 19 : 1;
      try {
        await first.query('BEGIN');
        await first.query(...(lead === 'initial' ? initial : again));
        const rivals = Promise.allSettled(Array.from({ length: count }, (_, i) =>
          run(...(lead === 'reprint' && i === 0 ? initial : again))));
        const deadline = Date.now() + 5000;
        while ((await first.query(`SELECT FROM pg_locks WHERE NOT granted
          AND transactionid = pg_current_xact_id()::xid`)).rowCount !== count) {
          assert.ok(Date.now() < deadline, `expected ${count} concurrent waiters on the grant`);
          await sleep(20);
        }
        await first.query(finish);
        for (const rival of await rivals) {
          if (finish === 'ROLLBACK') assert.equal(rival.status, 'fulfilled');
          else {
            assert.equal(rival.status, 'rejected');
            assert.equal(rival.reason.code, '23505');
          }
        }
      } finally { first.release(true); }
      const issued = (lead === 'initial') === (finish === 'COMMIT');
      const owners = await run(`SELECT user_id FROM print_jobs j JOIN sticker_issuances i ON j.issuance_id = i.id
        WHERE coalesce(j.reprint_grant_id, i.tap_grant_id) = $1`, [args(1)[0]]);
      assert.deepEqual(owners.rows, [{ user_id: issued ? other : args()[1] }]);
      assert.equal((await run('SELECT FROM sticker_issuances')).rowCount, issued ? 2 : 1);
    });
  }

  test('B2: issuance and print job get distinct UUIDv7 defaults and unique primary keys', async t => {
    const { run, args, other } = await setup(t, 'ids');
    await assert.doesNotReject(async () => {
      const a = (await run(issue, args())).rows[0];
      const b = (await run(job, [a.id])).rows[0];
      assert.match(a.id, uuid7);
      assert.match(b.id, uuid7);
      assert.notEqual(a.id, b.id);
      await assert.rejects(run(explicit, [...args(1, other), a.id, null]),
        { code: '23505', constraint: 'sticker_issuances_pkey' });
      const next = (await run(issue, args(1, other))).rows[0];
      await assert.rejects(run(explicitJob, [b.id, next.id]), { code: '23505', constraint: 'print_jobs_pkey' });
    });
  });

  test('B2: require valid references, fields, UUIDv7 variants and finite ordered times', async t => {
    const { run, args, other, pool } = await setup(t, 'invalid');
    const id = '019535d9-3df7-79fb-b466-fa907fa17fa0';
    const existing = (await run(issue, args())).rows[0].id;
    const fields = [...args(1, other), id, null];
    const reject = (name: string, query: string, values: unknown[], code: string) =>
      t.test(name, async () => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await assert.rejects(client.query(query, values), { code });
        } finally {
          await client.query('ROLLBACK');
          client.release();
        }
      });
    for (const [i, name] of ['tap_grant_id', 'user_id', 'gym_id', 'issued_at', 'marker_bits', 'id'].entries()) {
      await reject('missing ' + name, explicit, fields.with(i, null), '23502');
    }
    await reject('missing job id', explicitJob, [null, existing], '23502');
    await reject('missing issuance_id', job, [null], '23502');
    await reject('unknown grant', issue, args(1, other).with(0, id), '23503');
    await reject('unknown user', issue, args(1, id), '23503');
    await reject('unknown gym', issue, args(1, other, -1), '23503');
    await reject('unknown issuance', job, [id], '23503');
    for (const [name, bad] of [['UUIDv4', id.replace('-79fb', '-49fb')], ['variant', id.replace('-b466', '-0466')]]) {
      await reject('issuance ' + name, explicit, fields.with(5, bad), '23514');
      await reject('job ' + name, explicitJob, [bad, existing], '23514');
    }
    await reject('infinite issue', explicit, fields.with(3, '-infinity'), '23514');
    await reject('infinite end', explicit, fields.with(6, 'infinity'), '23514');
    await reject('end before issue', explicit, fields.with(6, '2028-02-28T00:00:00Z'), '23514');
  });

  test('B2: member, gym and Seoul midnight separate current issuances', async t => {
    const { run, args, other } = await setup(t, 'scope');
    const gym = (await run("INSERT INTO gyms (slug) VALUES ('other') RETURNING id")).rows[0].id;
    const day = async (values: unknown[]) => (await run(issue, values)).rows[0].issued_on;
    assert.equal(await day(args()), '2028-02-29');
    assert.equal(await day(args(1, other)), '2028-02-29');
    assert.equal(await day(args(2, undefined, gym)), '2028-02-29');
    assert.equal(await day(args(3, undefined, undefined, midnight)), '2028-03-01');
    await assert.rejects(run(issue, args(4, undefined, undefined, '2028-02-28T15:00:00Z')), { code: '23505' });
  });

  test('B2: reissue preserves the old job and never frees the original grant', async t => {
    const { run, args, other, apply } = await setup(t, 'reissue');
    const at = '2028-02-29T14:59:59Z';
    const old = (await run(issue, args(0, undefined, undefined, at))).rows[0];
    const first = (await run(job, [old.id])).rows[0];
    await run('UPDATE sticker_issuances SET ended_at = $1 WHERE id = $2', [before, old.id]);
    const next = (await run(issue, args(1))).rows[0];
    const second = (await run(job, [next.id])).rows[0];
    await assert.rejects(run(issue, args(0, other)), { code: '23505', constraint: 'sticker_issuances_tap_grant_id_unique' });
    await assert.rejects(run(job, [old.id]), { code: '23505', constraint: 'print_jobs_issuance_id_unique' });
    await assert.rejects(run(issue, args(2)), { code: '23505', constraint: 'sticker_issuances_current' });
    await apply();
    assert.deepEqual((await run(`SELECT i.id, j.id AS job, i.ended_at FROM sticker_issuances i
      JOIN print_jobs j ON j.issuance_id = i.id ORDER BY i.issued_at`)).rows, [
      { id: old.id, job: first.id, ended_at: new Date(before) },
      { id: next.id, job: second.id, ended_at: null },
    ]);
  });

  for (const race of ['grant', 'member', 'job']) {
    test(`B2: twenty concurrent attempts for one ${race} leave one owner and job`, async t => {
      const { pool, run, args, other } = await setup(t, race, 20);
      const pair = `WITH issued AS (${issue})
        INSERT INTO print_jobs (issuance_id) SELECT id FROM issued RETURNING id`;
      const query = race === 'job' ? job : pair;
      const initial = race === 'job' ? [(await run(issue, args())).rows[0].id] : args();
      const first = await pool.connect();
      try {
        await first.query('BEGIN');
        const winner = (await first.query(query, initial)).rows[0];
        const rivals = Promise.allSettled(Array.from({ length: 19 }, (_, i) => {
          if (race === 'job') return run(job, initial);
          return run(pair, race === 'member' ? args(i + 1) : args(i + 1, i % 2 ? undefined : other).with(0, initial[0]));
        }));
        const deadline = Date.now() + 5000;
        while ((await first.query(`SELECT FROM pg_locks WHERE NOT granted
          AND transactionid = pg_current_xact_id()::xid`)).rowCount !== 19) {
          assert.ok(Date.now() < deadline, 'expected 19 concurrent waiters for ' + race);
          await sleep(20);
        }
        await first.query('COMMIT');
        for (const result of await rivals) {
          assert.equal(result.status, 'rejected');
          assert.equal(result.reason.code, '23505');
        }
        assert.deepEqual((await run('SELECT user_id FROM sticker_issuances')).rows, [{ user_id: args()[1] }]);
        assert.deepEqual((await run('SELECT id FROM print_jobs')).rows, [winner]);
      } finally { first.release(true); }
    });
  }

  test('B2: a duplicate job rolls back reissue and restores the current issuance', async t => {
    const { pool, run, args } = await setup(t, 'rollback');
    const old = (await run(issue, args())).rows[0];
    const original = (await run(job, [old.id])).rows[0];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE sticker_issuances SET ended_at = issued_at WHERE id = $1', [old.id]);
      const next = (await client.query(issue, args(1))).rows[0];
      await client.query(job, [next.id]);
      await assert.rejects(client.query(job, [next.id]), { code: '23505', constraint: 'print_jobs_issuance_id_unique' });
      await client.query('ROLLBACK');
    } finally { client.release(true); }
    assert.deepEqual((await run('SELECT id, ended_at FROM sticker_issuances')).rows, [{ id: old.id, ended_at: null }]);
    assert.deepEqual((await run('SELECT id FROM print_jobs')).rows, [original]);
  });

  test('B2: migration times out on a busy users table and rolls back', async t => {
    const { pool, run, apply } = await freshDatabase(t, 'ledger_lock', 8);
    const writer = await pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('LOCK users IN ROW EXCLUSIVE MODE');
      const [result] = await Promise.allSettled([apply()]);
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.cause?.code ?? result.reason.code, '55P03');
    } finally { writer.release(true); }
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, 8);
    assert.deepEqual((await run(`SELECT to_regclass('sticker_issuances') AS i, to_regclass('print_jobs') AS j`)).rows,
      [{ i: null, j: null }]);
    await apply();
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, journalLength);
  });
}
