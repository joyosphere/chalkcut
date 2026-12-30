import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { issueNfc } from '../nfc-checkin/issuance.js';

const host = process.env.CHALKCUT_TEST_SOCKET ?? '';
if (!/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Private PostgreSQL fixture required');
const upgrade = readFileSync(join(host, '0011_reprint_jobs.sql'), 'utf8');

async function setup(t: TestContext, database: string) {
  const db = new pg.Pool({ host, database, port: 5432, user: 'fixture', statement_timeout: 10000 });
  t.after(() => db.end());
  assert.equal((await db.query('SHOW server_version_num')).rows[0].server_version_num, '180007');
  await db.query(readFileSync(join(host, 'through-0010.sql'), 'utf8'));
  const gymId = (await db.query("SELECT id FROM gyms WHERE slug = 'theclimb-seongsu'")).rows[0].id;
  const users = await db.query('INSERT INTO users (id) VALUES (uuidv7()), (uuidv7()) RETURNING id');
  const taps = users.rows.map(({ id }, i) => ({ userId: id, gymId, tokenHash: String(i).repeat(64),
    issuedAt: new Date('2027-08-31T00:15:00+09:00'), dictionaryVersion: 'v1', markers: [i ? '1111' : '0001'] }));
  return { db, taps };
}

// Observe actual waiters before releasing each barrier. A timeout is a failure, never a signal to proceed.
async function waiting(client: pg.PoolClient, count: number, tables?: string[]) {
  const until = Date.now() + 3000;
  while ((await client.query(`SELECT FROM pg_locks WHERE NOT granted AND CASE
    WHEN $1::regclass[] IS NULL THEN transactionid = pg_current_xact_id()::xid
    ELSE database = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND relation = ANY($1) END`, [tables])).rowCount !== count) {
    assert.ok(Date.now() < until, `expected ${count} waiters on ${tables ?? 'member rows'}`);
    await sleep(10);
  }
}

for (const first of ['issue', 'upgrade']) {
  test(`L2B: ${first} first during 0011 keeps both issuances and reservations without retry`, async t => {
    const { db, taps } = await setup(t, `nfc_${first}_first`);
    // Give today's writer its independent timestamp column before replaying the 0011 lock race.
    await db.query(readFileSync(join(host, '0013_print_job_request_time.sql'), 'utf8'));
    const gate = await db.connect();
    const migration = await db.connect();
    try {
      await migration.query('BEGIN');
      // Pause the real 0011 after altering print_jobs, before requesting its first tap_grants FK.
      const split = upgrade.indexOf('ALTER TABLE "print_grant_uses"');
      assert.ok(split > 0);
      if (first === 'upgrade') await migration.query(upgrade.slice(0, split));
      else await gate.query('BEGIN; SELECT FROM users FOR UPDATE');

      const outcomes = Promise.all(taps.map(tap => issueNfc(db, tap).catch(error => error.code)));
      await waiting(gate, 2, first === 'upgrade' ? ['print_jobs'] : undefined);

      const remaining = first === 'upgrade' ? upgrade.slice(split) : upgrade;
      const applied = migration.query(`${remaining}\nCOMMIT`).then(() => 'committed', error => error.code);
      if (first === 'issue') {
        await waiting(gate, 1, ['print_jobs', 'tap_grants']);
        await gate.query('COMMIT');
      }
      assert.deepEqual([await applied, ...await outcomes], ['committed', 'created', 'created']);
      const saved = await db.query(`SELECT g.token_hash, i.user_id, i.marker_bits, j.id IS NOT NULL AS job,
        r.tap_grant_id IS NOT NULL AS reserved FROM tap_grants g
        FULL JOIN sticker_issuances i ON i.tap_grant_id = g.id FULL JOIN print_jobs j ON j.issuance_id = i.id
        FULL JOIN print_grant_uses r ON r.tap_grant_id = g.id ORDER BY g.token_hash`);
      assert.deepEqual(saved.rows, taps.map(tap => ({ token_hash: tap.tokenHash, user_id: tap.userId,
        marker_bits: tap.markers[0], job: true, reserved: true })));
    } finally {
      gate.release(true);
      migration.release(true);
    }
  });
}

test('L2B: 0011 reserves an issuance committed while its trigger waits even without a job', async t => {
  const { db, taps: [tap] } = await setup(t, 'nfc_backfill');
  const grant = (await db.query('INSERT INTO tap_grants (token_hash) VALUES ($1) RETURNING id', [tap.tokenHash])).rows[0];
  const writer = await db.connect();
  try {
    await writer.query('BEGIN');
    await writer.query(`INSERT INTO sticker_issuances
      (tap_grant_id, user_id, gym_id, issued_at, dictionary_version, marker_bits) VALUES ($1,$2,$3,$4,$5,$6)`,
      [grant.id, tap.userId, tap.gymId, tap.issuedAt, tap.dictionaryVersion, tap.markers[0]]);
    const applied = Promise.allSettled([db.query(`BEGIN;\n${upgrade}\nCOMMIT`)]);
    await waiting(writer, 1, ['sticker_issuances']);
    await writer.query('COMMIT');
    assert.equal((await applied)[0].status, 'fulfilled');
    assert.deepEqual((await db.query('SELECT tap_grant_id FROM print_grant_uses')).rows, [{ tap_grant_id: grant.id }]);
    assert.equal((await db.query('SELECT FROM print_jobs')).rowCount, 0);
  } finally { writer.release(true); }
});
