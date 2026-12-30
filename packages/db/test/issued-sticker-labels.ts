import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { MigrationFixture } from './support/migration.ts';

const before = '2026-12-13T14:59:59.999Z';
const midnight = '2026-12-13T15:00:00Z';
const insert = `INSERT INTO issued_sticker_labels (gym_id, issued_at, marker_id, qr_code, request_id)
  VALUES ($1, $2, $3, $4, $5) RETURNING issued_on::text, issued_at`;
const qr = '0123456789abcdef'.repeat(2);
const request = '00000000-0000-4000-8000-000000000001';
const otherQr = 'a'.repeat(32);
const otherRequest = '00000000-0000-4000-8000-000000000002';

export function testIssuedStickerLabels({ freshDatabase, journalLength, DEPLOYED_REGISTRATION }: MigrationFixture) {
  async function empty(t: TestContext, name: string) {
    const db = await freshDatabase(t, `labels_${name}`);
    await db.apply();
    const gym = (await db.run("SELECT id FROM gyms WHERE slug = 'theclimb-seongsu'")).rows[0].id;
    const other = (await db.run("INSERT INTO gyms (slug) VALUES ('other') RETURNING id")).rows[0].id;
    return { ...db, gym, other };
  }

  test('L1-1: a fresh install and rerun preserve history and labels', async t => {
    const { apply, run, gym, hasColumn } = await empty(t, 'empty');
    await hasColumn('issued_sticker_labels', 'request_id');
    await run(insert, [gym, before, 0, qr, request]);
    const history = async () => (await run('SELECT * FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
    const first = await history();
    assert.equal(first.length, journalLength);
    await apply();
    assert.deepEqual(await history(), first);
    assert.deepEqual((await run('SELECT qr_code FROM issued_sticker_labels')).rows, [{ qr_code: qr }]);
  });

  test('L1-1: upgrade preserves claims and clips without inventing labels', async t => {
    const { apply, run, hasColumn } = await freshDatabase(t, 'labels_upgrade', 4);
    const register = (code: string) => run(DEPLOYED_REGISTRATION, ['theclimb-seongsu', before, code, 'legacy']);
    await register('A1');
    await run("INSERT INTO users (id) VALUES ($1)", [request]);
    await run('UPDATE sticker_claims SET owner_user_id = $1', [request]);
    await run(`INSERT INTO clips (id, user_id, gym_id, sticker_code, captured_at)
      SELECT 'clip', owner_user_id, gym_id, code, registered_at FROM sticker_claims`);
    await run("INSERT INTO clip_objects VALUES ('object', 'clip', 'original', $1)", [before]);
    const records = async () => (await run(`SELECT row_to_json(s), to_jsonb(c) AS clip, to_jsonb(o) AS object
      FROM sticker_claims s JOIN clips c ON s.code = c.sticker_code JOIN clip_objects o ON c.id = o.clip_id`)).rows;
    const original = await records();
    assert.equal(original.length, 1);
    for (let i = 0; i < 2; i++) {
      await apply();
      await hasColumn('issued_sticker_labels', 'gym_id');
      assert.deepEqual(await records(), original);
      assert.equal((await run('SELECT FROM issued_sticker_labels')).rowCount, 0);
    }
    assert.deepEqual((await register('A2')).rows, [{ known_gym: true, claimed: true }]);
  });

  test('L1-1: a gym writer delays the FK but not registration; timeout rolls back', async t => {
    const { apply, pool, run, waiting } = await freshDatabase(t, 'labels_lock', 4);
    const writer = await pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('LOCK gyms IN ROW EXCLUSIVE MODE');
      const migration = Promise.allSettled([apply()]);
      await waiting('ShareRowExclusiveLock', 'gyms');
      const visit = await run(DEPLOYED_REGISTRATION, ['theclimb-seongsu', before, 'A1', 'legacy']);
      assert.deepEqual(visit.rows, [{ known_gym: true, claimed: true }]);
      await waiting('ShareRowExclusiveLock', 'gyms');
      const [result] = await migration;
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.cause?.code ?? result.reason.code, '55P03');
    } finally { writer.release(true); }
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, 4);
    assert.equal((await run("SELECT to_regclass('issued_sticker_labels') AS labels")).rows[0].labels, null);
    await apply();
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, journalLength);
  });

  test('L1-2: only one concurrent issue wins a marker in the same gym and Seoul day', async t => {
    const { pool, run, gym, waiting, hasColumn } = await empty(t, 'race');
    await hasColumn('issued_sticker_labels', 'marker_id');
    const first = await pool.connect();
    try {
      await first.query('BEGIN');
      await first.query(insert, [gym, '2026-12-13T01:00:00Z', 0, qr, request]);
      const rival = Promise.allSettled([run(insert, [gym, before, 0, otherQr, otherRequest])]);
      await waiting('ShareLock');
      await first.query('COMMIT');
      const [result] = await rival;
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.code, '23505');
      assert.deepEqual((await run('SELECT request_id FROM issued_sticker_labels')).rows, [{ request_id: request }]);
    } finally { first.release(true); }
  });

  test('L1-2: a marker is reusable at another gym or at Seoul midnight', async t => {
    const { run, gym, other, hasColumn } = await empty(t, 'midnight');
    await hasColumn('issued_sticker_labels', 'issued_on');
    await run("SET TIME ZONE 'UTC'");
    const day = await run(insert, [gym, before, 0, qr, request]);
    assert.deepEqual(day.rows, [{ issued_on: '2026-12-13', issued_at: new Date(before) }]);
    await run(insert, [other, before, 0, otherQr, otherRequest]);
    const next = await run(insert, [gym, midnight, 0, 'b'.repeat(32), '00000000-0000-4000-8000-000000000003']);
    assert.deepEqual(next.rows, [{ issued_on: '2026-12-14', issued_at: new Date(midnight) }]);
  });

  test('L1-3: markers 0 and 49 need no member and create no claims', async t => {
    const { run, gym, hasColumn } = await empty(t, 'anonymous');
    await hasColumn('issued_sticker_labels', 'marker_id');
    await run(insert, [gym, before, 0, qr, request]);
    await run(insert, [gym, before, 49, otherQr, otherRequest]);
    assert.equal((await run('SELECT FROM users')).rowCount, 0);
    assert.equal((await run('SELECT FROM sticker_claims')).rowCount, 0);
    assert.deepEqual((await run('SELECT marker_id FROM issued_sticker_labels ORDER BY 1')).rows, [{ marker_id: 0 }, { marker_id: 49 }]);
  });

  test('L1-3: all inputs are required, the gym must exist and the marker must fit the dictionary', async t => {
    const { run, gym, hasColumn } = await empty(t, 'inputs');
    await hasColumn('issued_sticker_labels', 'gym_id');
    const valid = [gym, before, 1, qr, request];
    for (const i of valid.keys()) await assert.rejects(run(insert, valid.with(i, null)), { code: '23502' });
    await assert.rejects(run(insert, valid.with(0, -1)), { code: '23503' });
    for (const n of [-1, 50]) await assert.rejects(run(insert, valid.with(2, n)), { code: '23514' });
    await assert.rejects(run(insert, valid.with(2, '1.5')), { code: '22P02' });
    await assert.rejects(run(insert, valid.with(4, 'invalid')), { code: '22P02' });
  });

  test('L1-3: a finite instant alone determines the Seoul date', async t => {
    const { run, gym, hasColumn } = await empty(t, 'time');
    await hasColumn('issued_sticker_labels', 'issued_at');
    const add = (at: string) => run(insert, [gym, at, 1, qr, request]);
    for (const at of ['infinity', '-infinity']) await assert.rejects(add(at), { code: '23514' });
    await assert.rejects(add('2026-02-30T00:00:00Z'), { code: '22008' });
    await add(midnight);
    await assert.rejects(run("UPDATE issued_sticker_labels SET issued_on = '2026-12-13'"), { code: '428C9' });
  });

  test('L1-3: only 32 lowercase hexadecimal QR characters are accepted', async t => {
    const { run, gym, hasColumn } = await empty(t, 'format');
    await hasColumn('issued_sticker_labels', 'qr_code');
    for (const bad of ['', qr.slice(1), `${qr}0`, qr.toUpperCase(), 'g'.repeat(32), `${qr}\n`]) {
      await assert.rejects(run(insert, [gym, before, 1, bad, request]), { code: '23514' });
    }
  });

  for (const field of ['qr_code', 'request_id']) {
    test(`L1-4: ${field} alone is globally unique across gyms, days and markers`, async t => {
      const { run, gym, other, hasColumn } = await empty(t, field);
      await hasColumn('issued_sticker_labels', field);
      await run(insert, [gym, before, 0, qr, request]);
      const collision = field === 'qr_code' ? [qr, otherRequest] : [otherQr, request];
      await assert.rejects(run(insert, [other, midnight, 49, ...collision]), { code: '23505' });
      assert.equal((await run(insert, [other, midnight, 49, otherQr, otherRequest])).rowCount, 1);
    });
  }
}
