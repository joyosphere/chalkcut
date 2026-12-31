import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import type { MigrationFixture } from './support/migration.ts';

const digest = createHash('sha256').update('test-cookie').digest('hex');
const expiry = new Date('2026-12-14T00:05:00Z');
const valid: (string | Date | null)[] = [digest, 'test-state', 'test-nonce', 'test-verifier', 'checkin', expiry];
const insert = `INSERT INTO login_attempts (cookie_hash, state, nonce, verifier, destination, expires_at)
  VALUES ($1, $2, $3, $4, $5, $6)`;

export function testLoginAttempts({ freshDatabase, journalLength }: MigrationFixture) {
  async function install(t: TestContext, name: string) {
    const db = await freshDatabase(t, `attempts_${name}`);
    await db.apply();
    return db;
  }

  test('B2a: fresh install and rerun retain only the six login attempt fields', async t => {
    const { apply, run, hasColumn } = await install(t, 'fresh');
    await hasColumn('login_attempts', 'cookie_hash');
    await run(insert, valid);
    const history = async () => (await run('SELECT * FROM drizzle.__drizzle_migrations ORDER BY id')).rows;
    const before = await history();
    assert.equal(before.length, journalLength);
    await apply();
    assert.deepEqual(await history(), before);
    assert.deepEqual((await run('SELECT * FROM login_attempts')).rows, [{
      cookie_hash: digest, state: 'test-state', nonce: 'test-nonce', verifier: 'test-verifier',
      destination: 'checkin', expires_at: expiry,
    }]);
  });

  test('B2a: upgrade from 0004 and rerun preserve existing rows without creating attempts', async t => {
    const { apply, run, hasColumn } = await freshDatabase(t, 'attempts_upgrade', 5);
    const user = '00000000-0000-4000-8000-000000000001';
    await run('INSERT INTO users (id) VALUES ($1)', [user]);
    await run("INSERT INTO auth_identities (issuer, subject, user_id) VALUES ('test', 'subject', $1)", [user]);
    await run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [digest, user, expiry]);
    await run(`INSERT INTO issued_sticker_labels (request_id, gym_id, issued_at, marker_id, qr_code)
      SELECT $1, id, $2, 1, $3 FROM gyms WHERE slug = 'theclimb-seongsu'`, [user, expiry, 'a'.repeat(32)]);
    await run(`INSERT INTO sticker_claims (gym_id, registered_on, registered_at, code, owner, owner_user_id)
      SELECT gym_id, issued_on, issued_at, qr_code, 'test-owner', $1 FROM issued_sticker_labels`, [user]);
    await run(`INSERT INTO clips (id, user_id, gym_id, sticker_code, captured_at)
      SELECT 'clip', owner_user_id, gym_id, code, registered_at FROM sticker_claims`);
    await run("INSERT INTO clip_objects VALUES ('object', 'clip', 'original', $1)", [expiry]);
    const records = async () => (await run(`SELECT to_jsonb(u) AS member, to_jsonb(a) AS identity, to_jsonb(s) AS session,
      to_jsonb(g) AS gym, to_jsonb(l) AS label, to_jsonb(r) AS claim, to_jsonb(c) AS clip, to_jsonb(o) AS object
      FROM users u JOIN auth_identities a ON a.user_id = u.id JOIN sessions s ON s.user_id = u.id
      JOIN sticker_claims r ON r.owner_user_id = u.id JOIN gyms g ON g.id = r.gym_id
      JOIN issued_sticker_labels l ON l.qr_code = r.code JOIN clips c ON c.sticker_code = r.code
      JOIN clip_objects o ON o.clip_id = c.id`)).rows;
    const original = await records();
    assert.equal(original.length, 1);
    for (let i = 0; i < 2; i++) {
      await apply();
      await hasColumn('login_attempts', 'expires_at');
      assert.deepEqual(await records(), original);
      assert.equal((await run('SELECT FROM login_attempts')).rowCount, 0);
      assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, journalLength);
    }
  });

  test('B2a: each login attempt field is required', async t => {
    const { run } = await install(t, 'required');
    for (const i of valid.keys()) await assert.rejects(run(insert, valid.with(i, null)), { code: '23502' });
  });

  test('B2a: the cookie digest alone is the primary key', async t => {
    const { run } = await install(t, 'primary');
    const key = await run(`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = to_regclass('public.login_attempts') AND contype = 'p'`);
    assert.deepEqual(key.rows, [{ definition: 'PRIMARY KEY (cookie_hash)' }]);
    await run(insert, valid);
    await assert.rejects(run(insert, [digest, 'other-state', 'other-nonce', 'other-verifier', 'clips', new Date(0)]),
      { code: '23505' });
  });

  test('B2a: the cookie digest must be 64 lowercase hexadecimal characters', async t => {
    const { run } = await install(t, 'digest');
    for (const bad of ['', 'test-cookie', digest.slice(1), `${digest}0`, digest.toUpperCase(), 'g'.repeat(64), `${digest}\n`]) {
      await assert.rejects(run(insert, valid.with(0, bad)), { code: '23514' });
    }
  });

  test('B2a: state, nonce and verifier cannot be blank', async t => {
    const { run } = await install(t, 'blank');
    for (const i of [1, 2, 3]) {
      for (const blank of ['', ' \t\n']) await assert.rejects(run(insert, valid.with(i, blank)), { code: '23514' });
    }
  });

  test('Login destinations: a fresh install accepts home, poster and onsite', async t => {
    const { run, apply } = await install(t, 'new_destinations');
    const destinations = ['home', 'poster', 'onsite'];
    for (const destination of destinations) {
      await t.test(destination, async () => {
        const key = createHash('sha256').update(destination).digest('hex');
        await assert.doesNotReject(run(insert, valid.with(0, key).with(4, destination)));
      });
    }
    await apply();
    const saved = await run('SELECT destination FROM login_attempts ORDER BY destination COLLATE "C"');
    assert.deepEqual(saved.rows, [{ destination: 'home' }, { destination: 'onsite' }, { destination: 'poster' }]);
  });

  test('Login destinations: upgrade from 0013 and rerun preserve checkin and clips', async t => {
    const { run, apply } = await freshDatabase(t, 'attempts_0013', 14);
    await run(insert, valid);
    await run(insert, valid.with(0, 'a'.repeat(64)).with(4, 'clips'));
    const attempts = async () => (await run('SELECT * FROM login_attempts ORDER BY cookie_hash')).rows;
    const original = await attempts();
    await apply();
    assert.deepEqual(await attempts(), original);
    await apply();
    assert.deepEqual(await attempts(), original);
    await assert.doesNotReject(run(insert, valid.with(0, 'b'.repeat(64)).with(4, 'home')));
  });

  test('Login destinations: a busy table cancels the upgrade and allows a retry', async t => {
    const { pool, run, apply } = await freshDatabase(t, 'attempts_lock', 14);
    const reader = await pool.connect();
    try {
      await reader.query('BEGIN');
      await reader.query('SELECT FROM login_attempts');
      const [result] = await Promise.allSettled([apply()]);
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.cause?.code ?? result.reason.code, '55P03');
    } finally { reader.release(true); }
    assert.equal((await run('SELECT FROM drizzle.__drizzle_migrations')).rowCount, 14);
    await assert.rejects(run(insert, valid.with(4, 'home')), { code: '23514' });
    await apply();
    await assert.doesNotReject(run(insert, valid.with(4, 'home')));
  });

  test('B2a: destinations reject unknown names and return URLs', async t => {
    const { run } = await install(t, 'destination');
    for (const bad of ['', 'other', 'CLIPS', 'clips ', '/clips', '//example.invalid', 'https://example.invalid/',
      'HOME', ' poster', 'onsite\n', '/', '/home', 'poster?next=clips', '/onsite']) {
      await assert.rejects(run(insert, valid.with(4, bad)), { code: '23514', constraint: 'login_attempts_destination_check' });
    }
    assert.equal((await run(insert, valid.with(4, 'clips'))).rowCount, 1);
  });

  test('B2a: expiry must be a finite instant', async t => {
    const { run } = await install(t, 'expiry');
    for (const value of ['infinity', '-infinity']) {
      await assert.rejects(run(insert, valid.with(5, value)), { code: '23514' });
    }
    await assert.rejects(run(insert, valid.with(5, '2026-02-30T00:00:00Z')), { code: '22008' });
    const at = await run(`${insert} RETURNING expires_at`, valid.with(5, '2026-12-14T09:05:00+09:00'));
    assert.deepEqual(at.rows, [{ expires_at: expiry }]);
  });
}
