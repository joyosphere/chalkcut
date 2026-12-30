import { fileURLToPath } from 'node:url';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate as applyMigrations } from 'drizzle-orm/node-postgres/migrator';
import migrations from '../migrations/meta/_journal.json' with { type: 'json' };
import { testClipRecords } from './clip-records.ts';
import { testDeviceSessions } from './device-sessions.ts';
import { testIssuanceLedger } from './issuance-ledger.ts';
import { testIssuedStickerLabels } from './issued-sticker-labels.ts';
import { testLoginAttempts } from './login-attempts.ts';
import { testMarkerReuse } from './marker-reuse.ts';
import { testTapGrants } from './tap-grants.ts';
import { migrationFixture } from './support/migration.ts';

const socket = process.env.CHALKCUT_TEST_SOCKET;
assert.match(socket ?? '', /^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/);
const db = 'migration_test';
function sql(query, database = db) {
  const run = spawnSync('psql', ['-XAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-p', '5432', '-U', 'fixture', '-d', database, '-c', query], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
}
const migrate = (database = db) => spawnSync('npm', ['run', 'migrate'], {
  cwd: new URL('../../../', import.meta.url), encoding: 'utf8',
  env: { ...process.env, CHALKCUT_TEST_DATABASE: database },
});

async function applyPrefix(database, count) {
  // Replay the original SQL and journal entries without applying later migrations.
  const source = new URL('../migrations/', import.meta.url);
  const folder = join(socket, `prefix-${count}`);
  mkdirSync(join(folder, 'meta'), { recursive: true });
  const journal = JSON.parse(readFileSync(new URL('meta/_journal.json', source), 'utf8'));
  journal.entries = journal.entries.slice(0, count);
  writeFileSync(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
  for (const { tag } of journal.entries) {
    const file = `${tag}.sql`;
    copyFileSync(new URL(file, source), join(folder, file));
  }
  const pool = new pg.Pool({ host: socket, port: 5432, user: 'fixture', database });
  try {
    await applyMigrations(drizzle(pool), { migrationsFolder: folder });
  } finally {
    await pool.end();
  }
}

test('upgrade and rerun preserve the original owners and dates without inventing times', async () => {
  await applyPrefix(db, 1);
  assert.equal(sql("SELECT to_regclass('public.sticker_claims') IS NOT NULL"), 't');
  sql(`INSERT INTO sticker_claims VALUES
    ('theclimb-seongsu','2026-11-26','A1','alice'), ('theclimb-seongsu','2026-11-27','A1','bob')`);
  const history = () => sql('SELECT row_to_json(m)::text FROM drizzle.__drizzle_migrations AS m ORDER BY id');
  const original = history();
  // An unrecognised slug needs an explicit mapping; don't lose or silently adopt it.
  sql("INSERT INTO sticker_claims VALUES ('unmapped','2026-11-28','A1','casey')");
  const unmapped = migrate();
  assert.notEqual(unmapped.status, 0);
  assert.match(unmapped.stdout + unmapped.stderr, /unmapped gym/i);
  assert.equal(history(), original);
  assert.equal(sql("SELECT to_regclass('public.gyms') IS NULL"), 't');
  assert.equal(sql("SELECT owner FROM sticker_claims WHERE gym = 'unmapped'"), 'casey');
  sql("UPDATE sticker_claims SET gym = 'theclimb-seongsu' WHERE gym = 'unmapped'");
  const upgrade = migrate();
  assert.equal(upgrade.status, 0, upgrade.stderr);
  assert.equal(sql("SELECT to_regclass('public.gyms') IS NOT NULL"), 't');
  const owners = () => sql(`SELECT g.slug, c.registered_on, c.code, c.owner, c.registered_at IS NULL
    FROM sticker_claims c JOIN gyms g ON c.gym_id = g.id ORDER BY c.registered_on`);
  const expected = [
    'theclimb-seongsu|2026-11-26|A1|alice|t',
    'theclimb-seongsu|2026-11-27|A1|bob|t',
    'theclimb-seongsu|2026-11-28|A1|casey|t',
  ].join('\n');
  assert.equal(owners(), expected);
  const before = history();
  assert.equal(before.split('\n')[0], original);
  assert.equal(migrate().status, 0);
  assert.equal(history(), before);
  assert.equal(sql('SELECT count(*) FROM drizzle.__drizzle_migrations'), String(migrations.entries.length));
  assert.equal(owners(), expected);
});

test('untracked legacy claims are not adopted or overwritten', () => {
  const legacy = 'legacy_test';
  sql('CREATE TABLE sticker_claims (gym text NOT NULL, local_day date NOT NULL, code text NOT NULL, owner text NOT NULL, UNIQUE(gym, local_day, code))', legacy);
  sql("INSERT INTO sticker_claims VALUES ('gym','2026-11-26','A1','bob')", legacy);
  const result = migrate(legacy);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /sticker_claims.*already exists/);
  assert.equal(sql('SELECT owner FROM sticker_claims', legacy), 'bob');
});

test('account migration preserves main claims and enforces account constraints', async t => {
  const database = 'account_test';
  sql('CREATE DATABASE account_test', 'postgres');
  await applyPrefix(database, 2);
  const pool = new pg.Pool({ host: socket, port: 5432, user: 'fixture', database });
  t.after(() => pool.end());
  const run = (query, params) => pool.query(query, params);
  // Later migrations may add columns; the original ones must keep their values.
  const claims = async () => (await run('SELECT gym_id, registered_on, registered_at, code, owner FROM sticker_claims')).rows;
  await run(`INSERT INTO sticker_claims (gym_id, registered_on, code, owner)
    SELECT id, '2026-12-01', 'A1', 'legacy-owner' FROM gyms WHERE slug = 'theclimb-seongsu'`);
  const before = await claims();
  assert.equal(before.length, 1);
  const folder = new URL('../migrations/', import.meta.url);
  for (let i = 0; i < 2; i++) {
    await applyMigrations(drizzle(pool), { migrationsFolder: fileURLToPath(folder) });
    assert.deepEqual(await claims(), before);
  }
  const owner = '00000000-0000-4000-8000-000000000001';
  const other = '00000000-0000-4000-8000-000000000003';
  const missing = '00000000-0000-4000-8000-000000000002';
  // Each boundary has its own assertion even when the entire migration is missing.
  const exists = async name => assert.equal(
    (await run('SELECT to_regclass($1) IS NOT NULL AS present', [name])).rows[0].present, true, name);
  await t.test('members have a unique UUID and a creation time', async () => {
    await exists('public.users');
    assert.equal((await run('SELECT * FROM users')).rowCount, 0);
    await run('INSERT INTO users (id) VALUES ($1)', [other]);
    const { rows } = await run('INSERT INTO users (id) VALUES ($1) RETURNING created_at', [owner]);
    assert.ok(rows[0].created_at instanceof Date);
    await assert.rejects(run('INSERT INTO users (id) VALUES ($1)', [owner]), { code: '23505' });
    await assert.rejects(run('INSERT INTO users (id) VALUES ($1)', ['not-a-uuid']), { code: '22P02' });
    await assert.rejects(run('INSERT INTO users (id, created_at) VALUES ($1,NULL)', [missing]), { code: '23502' });
  });
  await t.test('identities require a member and a unique issuer-subject pair', async () => {
    await exists('public.auth_identities');
    const add = (issuer, subject, user) => run(
      'INSERT INTO auth_identities (issuer, subject, user_id) VALUES ($1,$2,$3) RETURNING created_at',
      [issuer, subject, user]);
    assert.ok((await add('provider-a', 'one', owner)).rows[0].created_at instanceof Date);
    await add('provider-b', 'one', owner);
    await add('provider-a', 'two', owner);
    await assert.rejects(add('provider-a', 'one', other), { code: '23505' });
    await assert.rejects(add('provider-a', 'three', missing), { code: '23503' });
    for (const args of [[null, 'one', owner], ['provider-a', null, owner], ['provider-c', 'one', null]]) {
      await assert.rejects(add(...args), { code: '23502' });
    }
  });
  await t.test('sessions require a member, a unique hash and an expiry; revocation is optional', async () => {
    await exists('public.sessions');
    const add = (hash, user, expiry) => run(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3) RETURNING revoked_at',
      [hash, user, expiry]);
    const expiry = '2026-12-02T00:00:00Z';
    assert.equal((await add('test-hash', owner, expiry)).rows[0].revoked_at, null);
    await assert.rejects(add('test-hash', other, expiry), { code: '23505' });
    await assert.rejects(add('other-hash', missing, expiry), { code: '23503' });
    for (const args of [[null, owner, expiry], ['another', null, expiry], ['another', owner, null]]) {
      await assert.rejects(add(...args), { code: '23502' });
    }
    const revoked = await run('UPDATE sessions SET revoked_at = now() RETURNING revoked_at');
    assert.ok(revoked.rows[0].revoked_at instanceof Date);
  });
});

const fixture = migrationFixture(socket, applyPrefix, migrations.entries.length);
testClipRecords(fixture);
testIssuedStickerLabels(fixture);
testLoginAttempts(fixture);
testDeviceSessions(fixture);
testTapGrants(fixture);
testIssuanceLedger(fixture);
testMarkerReuse(fixture);
