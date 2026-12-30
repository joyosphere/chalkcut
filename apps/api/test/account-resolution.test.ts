import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { resolveVerifiedAccount } from '../account-resolution.js';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Use npm test for a private PostgreSQL cluster');
const db = new pg.Pool({ host, port: 5432, database: 'postgres', user: 'fixture' });
const identity = { issuer: 'https://issuer.example', subject: 'subject-a', email: 'same@example.invalid' };

beforeEach(async () => { await db.query('DELETE FROM auth_identities; DELETE FROM users'); });
after(() => db.end());

async function counts() {
  return (await db.query(`SELECT (SELECT count(*)::int FROM users) AS users,
    (SELECT count(*)::int FROM auth_identities) AS identities`)).rows[0];
}

test('first login returns the UUID of the member linked to the verified identity', async () => {
  const id = await resolveVerifiedAccount(db, identity);
  const { rows } = await db.query(`SELECT u.id, i.issuer, i.subject FROM users u
    JOIN auth_identities i ON i.user_id = u.id`);
  assert.deepEqual(rows, [{ id, issuer: identity.issuer, subject: identity.subject }]);
  assert.deepEqual(await counts(), { users: 1, identities: 1 });
});

test('a different subject or issuer gets a separate member even with the same email', async () => {
  const identities = [identity, { ...identity, subject: 'subject-b' }, { ...identity, issuer: 'https://other.example' }];
  const ids = [];
  for (const claims of identities) ids.push(await resolveVerifiedAccount(db, claims));
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(await counts(), { users: 3, identities: 3 });
});

test('returning login resolves to the same UUID after an email change', async () => {
  const first = await resolveVerifiedAccount(db, identity);
  const updated = { ...identity, email: 'changed@example.invalid' };
  await assert.doesNotReject(async () => {
    assert.equal(await resolveVerifiedAccount(db, updated), first);
  });
  assert.deepEqual(await counts(), { users: 1, identities: 1 });
});

test('a failed identity insert propagates the error and rolls back its new member', async t => {
  await resolveVerifiedAccount(db, identity);
  await db.query('CREATE UNIQUE INDEX fixture_reject_second_identity ON auth_identities (issuer)');
  t.after(() => db.query('DROP INDEX fixture_reject_second_identity'));
  await assert.rejects(resolveVerifiedAccount(db, { ...identity, subject: 'subject-b' }),
    { code: '23505', constraint: 'fixture_reject_second_identity' });
  assert.deepEqual(await counts(), { users: 1, identities: 1 });
});

test('concurrent first logins both return the winning UUID without leaving an orphan', async () => {
  const gate = await db.connect();
  let requests: Promise<PromiseSettledResult<string>[]> | undefined;
  try {
    await gate.query('BEGIN');
    // Reads can finish, but neither request can create its member until both are waiting.
    await gate.query('LOCK TABLE users IN SHARE MODE');
    requests = Promise.allSettled([resolveVerifiedAccount(db, identity), resolveVerifiedAccount(db, identity)]);
    const deadline = Date.now() + 5000;
    for (;;) {
      const { rowCount } = await gate.query(`SELECT pid FROM pg_locks
        WHERE relation = 'users'::regclass AND NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`);
      if (rowCount === 2) break;
      assert.ok(Date.now() < deadline, 'both first logins must reach the member insert');
      await delay(10);
    }
  } finally {
    await gate.query('ROLLBACK');
    gate.release();
    await requests;
  }
  const [first, second] = await requests;
  assert.equal(first.status, 'fulfilled');
  assert.deepEqual(second, first);
  const { rows } = await db.query('SELECT user_id FROM auth_identities');
  assert.deepEqual(rows, [{ user_id: first.value }]);
  assert.deepEqual(await counts(), { users: 1, identities: 1 });
});
