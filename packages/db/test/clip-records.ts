import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MigrationFixture } from './support/migration.ts';

const RECORD_OBJECT = `INSERT INTO clip_objects (key, clip_id, part, stored_at)
  SELECT $2, id, $3, $4 FROM clips WHERE id = $1 AND blocked_reason IS NULL
  ON CONFLICT (clip_id, part) DO NOTHING`;
const MEMBER_CARDS = `SELECT c.id, t.key AS thumbnail, o.key AS original, o.stored_at AS original_stored_at
  FROM clips c JOIN clip_objects t ON t.clip_id = c.id AND t.part = 'thumbnail'
  LEFT JOIN clip_objects o ON o.clip_id = c.id AND o.part = 'original'
  WHERE c.user_id = $1 AND c.blocked_reason IS NULL ORDER BY c.captured_at, c.id`;

export function testClipRecords({ freshDatabase, journalLength, DEPLOYED_REGISTRATION }: MigrationFixture) {
  test('E3-1: an empty database takes every migration and a rerun changes nothing', async t => {
    const { apply, run, hasColumn } = await freshDatabase(t, 'clip_empty_test');
    const state = async () => [
      (await run('SELECT id, hash FROM drizzle.__drizzle_migrations ORDER BY id')).rows,
      (await run(`SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' ORDER BY 1, 2`)).rows,
      (await run(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE connamespace = 'public'::regnamespace ORDER BY 1`)).rows,
      (await run("SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1")).rows,
    ];
    await apply();
    await hasColumn('clips', 'id');
    const first = await state();
    assert.equal(first[0].length, journalLength);
    await apply();
    assert.deepEqual(await state(), first);
  });

  test('E3-2 to E3-6: clip records join a database at the previous schema without touching its claims', async t => {
    const { pool, run, apply, waiting, hasColumn } = await freshDatabase(t, 'clip_records_test', 3);
    const member = '00000000-0000-4000-8000-000000000011';
    const stranger = '00000000-0000-4000-8000-000000000012';
    await run('INSERT INTO users (id) VALUES ($1)', [member]);
    const gym = (await run("SELECT id FROM gyms WHERE slug = 'theclimb-seongsu'")).rows[0].id;
    for (const [code, owner, at] of [['A1', member, '2026-12-01T01:00:00Z'], ['A2', 'legacy-owner', null], ['A3', stranger, null]]) {
      await run('INSERT INTO sticker_claims (gym_id, registered_on, registered_at, code, owner) VALUES ($1, $2, $3, $4, $5)',
        [gym, '2026-12-01', at, code, owner]);
    }
    const original = 'SELECT gym_id, registered_on, registered_at, code, owner FROM sticker_claims ORDER BY code';
    const before = (await run(original)).rows;
    for (let i = 0; i < 2; i++) await apply();

    await t.test('E3-2: existing claims keep their values and no owner string becomes a member reference', async () => {
      await hasColumn('sticker_claims', 'owner_user_id');
      assert.deepEqual((await run(original)).rows, before);
      // Even an owner equal to a member's UUID is not evidence of a verified registration.
      const linked = await run('SELECT code, owner_user_id FROM sticker_claims ORDER BY code');
      assert.deepEqual(linked.rows, ['A1', 'A2', 'A3'].map(code => ({ code, owner_user_id: null })));
    });

    await t.test('E3-3: the deployed registration statement still claims a sticker', async () => {
      await hasColumn('sticker_claims', 'owner_user_id');
      const result = await run(DEPLOYED_REGISTRATION, ['theclimb-seongsu', '2026-12-02T03:00:00.000Z', 'B1', member]);
      assert.deepEqual(result.rows, [{ known_gym: true, claimed: true }]);
      const added = await run("SELECT owner, owner_user_id FROM sticker_claims WHERE code = 'B1'");
      assert.deepEqual(added.rows, [{ owner: member, owner_user_id: null }]);
      await run("UPDATE sticker_claims SET owner_user_id = $1 WHERE code = 'B1'", [member]);
      await assert.rejects(run("UPDATE sticker_claims SET owner_user_id = $1 WHERE code = 'B1'", [stranger]), { code: '23503' });
    });

    const stored = '2026-12-01T03:00:00Z';
    const clip = (id: string, user: string | null = member, venue = gym, reason: string | null = null, at: string | null = stored) =>
      run("INSERT INTO clips (id,user_id,gym_id,sticker_code,captured_at,blocked_reason) VALUES ($1,$2,$3,'A1',$4,$5)",
        [id, user, venue, at, reason]);
    const cards = async (id: string) => (await run(MEMBER_CARDS, [member])).rows.filter(row => row.id === id);
    const object = (id: string, key: string, part: string | null = 'thumbnail', at: string | null = stored) =>
      run('INSERT INTO clip_objects (clip_id,key,part,stored_at) VALUES ($1,$2,$3,$4)', [id, key, part, at]);

    for (const [part, other] of [['thumbnail', 'original'], ['original', 'thumbnail']]) {
      await t.test(`E3-4: ${part} keys cannot be reused as ${other}`, async () => {
        await hasColumn('clip_objects', 'key');
        await clip(part);
        await clip(part + '2');
        await object(part, part, part);
        await assert.rejects(object(part + '2', part, other), { code: '23505', constraint: 'clip_objects_pkey' });
        await assert.rejects(object(part + '2', part, part), { code: '23505' });
        await assert.rejects(object(part, part, other), { code: '23505' });
        await assert.rejects(object(part, 'different', part), { code: '23505' });
      });
    }
    await t.test('E3-4: clip IDs are unique and all references must exist', async () => {
      await hasColumn('clip_objects', 'clip_id');
      await assert.rejects(object('missing', 'absent'), { code: '23503' });
      await clip('repeat');
      await assert.rejects(clip('repeat'), { code: '23505' });
      await assert.rejects(clip('stranger', stranger), { code: '23503' });
      await assert.rejects(clip('unknown', member, gym + 1000), { code: '23503' });
    });

    await t.test('E3-4: concurrent thumbnail and original receipts have one winner', async () => {
      await hasColumn('clip_objects', 'key');
      await clip('first');
      await clip('second');
      const first = await pool.connect();
      try {
        await first.query('BEGIN');
        await first.query(RECORD_OBJECT, ['first', 'race', 'thumbnail', stored]);
        const result = Promise.allSettled([run(RECORD_OBJECT, ['second', 'race', 'original', stored])]);
        await waiting('ShareLock');
        await first.query('COMMIT');
        const [loser] = await result;
        assert.equal(loser.status, 'rejected');
        assert.equal(loser.reason.code, '23505');
        assert.deepEqual((await run("SELECT clip_id FROM clip_objects WHERE key = 'race'")).rows, [{ clip_id: 'first' }]);
      } finally { first.release(true); }
    });

    await t.test('E3-4: unusable input is rejected and an unreadable confirmation is expired', async () => {
      await hasColumn('clip_objects', 'stored_at');
      await assert.rejects(clip(' \t'), { code: '23514' });
      await clip('bad');
      await assert.rejects(object('bad', ' '), { code: '23514' });
      await assert.rejects(object('bad', 'k', 'poster'), { code: '23514' });
      await assert.rejects(object('bad', 'k', 'original', null), { code: '23502' });
      await object('bad', 'k', 'original', '-infinity');
      assert.ok((await run("SELECT FROM clip_objects WHERE key = 'k' AND stored_at + interval '168 hours' <= now()")).rowCount);
    });

    await t.test('E3-4: only a blocked clip may lack evidence and its reason is one of four', async () => {
      await hasColumn('clips', 'blocked_reason');
      for (const reason of ['invalid_evidence', 'key_conflict', 'unattributed', 'evidence_mismatch']) {
        await clip(reason, null, gym, reason, null);
      }
      await assert.rejects(clip('no-member', null), { code: '23514' });
      await assert.rejects(clip('no-time', member, gym, null, null), { code: '23514' });
      await assert.rejects(clip('unknown-reason', member, gym, 'other'), { code: '23514' });
    });

    await t.test('E3-4: a member list reads an index that starts with the member', async () => {
      await hasColumn('clips', 'user_id');
      const { rows } = await run(`SELECT a.attname FROM pg_index i
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
        WHERE i.indrelid = 'clips'::regclass`);
      assert.ok(rows.some(row => row.attname === 'user_id'), JSON.stringify(rows));
    });

    await t.test('E3-5: a clip stays one row, keeps its first original confirmation and refuses another original', async () => {
      await hasColumn('clip_objects', 'part');
      await clip('r1');
      await object('r1', 'thumb/r1');
      assert.deepEqual(await cards('r1'), [{ id: 'r1', thumbnail: 'thumb/r1', original: null, original_stored_at: null }]);
      const record = (key: string, at: string) => run(RECORD_OBJECT, ['r1', key, 'original', at]);
      assert.equal((await record('orig/r1', stored)).rowCount, 1);
      assert.equal((await record('orig/r1', '2026-12-04T03:00:00Z')).rowCount, 0);
      assert.equal((await record('orig/other', '2026-12-05T03:00:00Z')).rowCount, 0);
      await clip('blocked', member, gym, 'key_conflict');
      assert.equal((await run(RECORD_OBJECT, ['blocked', 'hidden', 'original', stored])).rowCount, 0);
      await clip('other');
      await assert.rejects(run(RECORD_OBJECT, ['other', 'thumb/r1', 'thumbnail', stored]), { code: '23505' });
      assert.deepEqual(await cards('r1'), [{ id: 'r1', thumbnail: 'thumb/r1', original: 'orig/r1', original_stored_at: new Date(stored) }]);
      assert.equal((await run("SELECT count(*)::int AS n FROM clips WHERE id = 'r1'")).rows[0].n, 1);
    });

    await t.test('E3-6: quarantine retains every key without offering the mismatch for playback', async () => {
      await clip('A');
      await clip('B');
      await object('A', 'T');
      await object('A', 'O1', 'original');
      const later = '2026-12-05T03:00:00Z';
      assert.equal((await run(RECORD_OBJECT, ['A', 'O2', 'original', later])).rowCount, 0);
      await assert.doesNotReject(object('A', 'O2', null, later));
      assert.deepEqual(await cards('A'), [{ id: 'A', thumbnail: 'T', original: 'O1', original_stored_at: new Date(stored) }]);
      await run("UPDATE clips SET blocked_reason = 'evidence_mismatch' WHERE id = 'A'");
      assert.deepEqual(await cards('A'), []);
      const owned = await run("SELECT key, part, stored_at FROM clip_objects WHERE clip_id = 'A' ORDER BY key");
      assert.deepEqual(owned.rows, [
        { key: 'O1', part: 'original', stored_at: new Date(stored) },
        { key: 'O2', part: null, stored_at: new Date(later) },
        { key: 'T', part: 'thumbnail', stored_at: new Date(stored) },
      ]);
      await assert.rejects(object('B', 'O2'), { code: '23505', constraint: 'clip_objects_pkey' });
    });
  });

  for (const table of ['users', 'sticker_claims']) {
    test(`E3: migration waits for ${table}, times out and rolls back`, async t => {
      const { pool, run, apply, waiting } = await freshDatabase(t, 'lock_' + table, 3);
      const holder = await pool.connect();
      const claims = table === 'sticker_claims';
      try {
        await holder.query('BEGIN');
        await holder.query(claims ? 'SELECT count(*) FROM sticker_claims' : 'LOCK users IN ROW EXCLUSIVE MODE');
        const migration = Promise.allSettled([apply()]);
        await waiting(claims ? 'AccessExclusiveLock' : 'ShareRowExclusiveLock', table);
        const visitor = run(DEPLOYED_REGISTRATION, ['theclimb-seongsu', '2026-12-02T03:00:00Z', 'L1', 'someone']);
        if (claims) await waiting('RowExclusiveLock', table);
        assert.deepEqual((await visitor).rows, [{ known_gym: true, claimed: true }]);
        if (!claims) await waiting('ShareRowExclusiveLock', table);
        const [result] = await migration;
        assert.equal(result.status, 'rejected');
        assert.equal(result.reason.cause?.code ?? result.reason.code, '55P03');
      } finally { holder.release(true); }
      const history = async () => (await run('SELECT * FROM drizzle.__drizzle_migrations')).rowCount;
      assert.equal(await history(), 3);
      assert.equal((await run("SELECT to_regclass('public.clips') AS clips")).rows[0].clips, null);
      await apply();
      assert.equal(await history(), journalLength);
    });
  }
}
