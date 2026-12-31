import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { issueNfc } from '../nfc-checkin/issuance.js';

const host = process.env.CHALKCUT_TEST_SOCKET ?? '';
if (!/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Private PostgreSQL fixture required');
const db = new pg.Pool({ host, port: 5432, database: 'nfc_test', user: 'fixture', max: 20,
  options: '-c deadlock_timeout=100ms' });
let users: string[], gymId: number;
before(async () => {
  assert.equal((await db.query('SHOW server_version_num')).rows[0].server_version_num, '180007');
  assert.equal((await db.query('SELECT FROM sticker_issuances')).rowCount, 0);
  await db.query(`CREATE OR REPLACE FUNCTION marker_reuse_period() RETURNS interval
    LANGUAGE sql IMMUTABLE RETURN interval '6 months'`);
  users = (await db.query('INSERT INTO users (id) SELECT uuidv7() FROM generate_series(1,6) RETURNING id'))
    .rows.map(row => row.id);
  gymId = (await db.query("SELECT id FROM gyms WHERE slug = 'theclimb-seongsu'")).rows[0].id;
});
beforeEach(async () => { await db.query('TRUNCATE print_jobs, print_grant_uses, sticker_issuances, tap_grants'); });
after(() => db.end());

const start = Date.parse('2027-08-31T00:15:00+09:00');
function request(index: number, token = index) {
  return { userId: users[index], gymId, tokenHash: token.toString().padStart(64, '0'),
    issuedAt: new Date(start), dictionaryVersion: 'v1', markers: ['0001'] };
}
async function counts() {
  return (await db.query(`SELECT (SELECT count(*)::int FROM tap_grants) AS grants,
    (SELECT count(*)::int FROM sticker_issuances) AS issued, (SELECT count(*)::int FROM print_jobs) AS jobs`)).rows[0];
}

async function jobRequests() {
  const { rows } = await db.query(`SELECT g.token_hash, i.user_id, i.marker_bits, j.requested_at
    FROM print_jobs j JOIN sticker_issuances i ON i.id = j.issuance_id
    JOIN print_grant_uses u ON u.tap_grant_id = COALESCE(j.reprint_grant_id, i.tap_grant_id)
    JOIN tap_grants g ON g.id = u.tap_grant_id`);
  return new Map(rows.map(({ token_hash, ...job }) => [token_hash, job]));
}

function expectedJobs(initial: ReturnType<typeof request>, ...reprints: ReturnType<typeof retap>[]) {
  return new Map([initial, ...reprints].map(tap => [tap.tokenHash, {
    user_id: initial.userId, marker_bits: initial.markers[0], requested_at: tap.issuedAt,
  }]));
}

test('L2: twenty requests from two members keep one owner and one linked job', async () => {
  const inputs = Array.from({ length: 20 }, (_, i) => ({
    ...request(i % 2, 0), issuedAt: new Date(start + 1 + i),
  }));
  const outcomes = await Promise.all(inputs.map(input => issueNfc(db, input)));
  assert.equal(outcomes.filter(value => value === 'created').length, 1);
  assert.equal(outcomes.filter(value => value === 'used').length, 19);
  assert.deepEqual(await counts(), { grants: 1, issued: 1, jobs: 1 });
  const winner = inputs[outcomes.indexOf('created')];
  const saved = await db.query(`SELECT i.user_id, i.gym_id, i.issued_on::text, i.marker_bits, i.dictionary_version,
    uuid_extract_version(g.id) AS grant_v, uuid_extract_version(i.id) AS issue_v, uuid_extract_version(j.id) AS job_v
    FROM tap_grants g JOIN sticker_issuances i ON i.tap_grant_id = g.id JOIN print_jobs j ON j.issuance_id = i.id
    WHERE g.token_hash = $1 AND i.ended_at IS NULL`, [winner.tokenHash]);
  assert.deepEqual(saved.rows, [{ user_id: winner.userId, gym_id: gymId, issued_on: '2027-08-31',
    marker_bits: '0001', dictionary_version: 'v1', grant_v: 7, issue_v: 7, job_v: 7 }]);
  assert.equal(await issueNfc(db, { ...winner, issuedAt: new Date(start + 99) }), 'used');
  assert.deepEqual(await jobRequests(), expectedJobs(winner));
});

test('L2: a failed job rolls back the grant and pattern before retry', async () => {
  await db.query('ALTER TABLE print_jobs ADD CONSTRAINT fail_job CHECK (false)');
  try {
    await assert.rejects(issueNfc(db, request(0)), { code: '23514', constraint: 'fail_job' });
    assert.deepEqual(await counts(), { grants: 0, issued: 0, jobs: 0 });
  } finally { await db.query('ALTER TABLE print_jobs DROP CONSTRAINT fail_job'); }
  const retry = { ...request(0), issuedAt: new Date(start + 37) };
  assert.equal(await issueNfc(db, retry), 'created');
  assert.deepEqual(await counts(), { grants: 1, issued: 1, jobs: 1 });
  assert.deepEqual(await jobRequests(), expectedJobs(retry));
});

test('L2: ending never revives an address or frees its pattern for a replacement', async () => {
  assert.equal(await issueNfc(db, request(0)), 'created');
  await db.query('UPDATE sticker_issuances SET ended_at = issued_at');
  const replacement = { ...request(0, 1), dictionaryVersion: 'v2', markers: ['1000', '1111'] };
  assert.equal(await issueNfc(db, replacement), 'created');
  assert.equal(await issueNfc(db, request(1, 0)), 'used');
  assert.deepEqual((await db.query(`SELECT marker_bits, ended_at = issued_at AS ended
    FROM sticker_issuances ORDER BY marker_bits`)).rows, [
    { marker_bits: '0001', ended: true }, { marker_bits: '1111', ended: null }]);
  assert.deepEqual(await counts(), { grants: 2, issued: 2, jobs: 2 });
});

test('L2: dictionary changes and rotation cannot shorten six months to leap day', async () => {
  assert.equal(await issueNfc(db, request(0)), 'created');
  const next = { ...request(1), dictionaryVersion: 'v2', markers: ['0100'],
    issuedAt: new Date('2028-02-29T00:14:59.999+09:00') };
  assert.equal(await issueNfc(db, next), 'exhausted');
  assert.deepEqual(await counts(), { grants: 1, issued: 1, jobs: 1 });
  next.issuedAt = new Date('2028-02-29T00:15:00+09:00');
  assert.equal(await issueNfc(db, next), 'created');
  assert.deepEqual(await counts(), { grants: 2, issued: 2, jobs: 2 });
});

test('L2: prefer a never-used pattern after the reuse period', async () => {
  assert.equal(await issueNfc(db, request(0)), 'created');
  const next = { ...request(1), markers: ['0010', '1111'], issuedAt: new Date('2028-03-01T00:00:00Z') };
  assert.equal(await issueNfc(db, next), 'created');
  const saved = await db.query('SELECT marker_bits FROM sticker_issuances WHERE user_id = $1', [next.userId]);
  assert.equal(saved.rows[0].marker_bits, '1111');
  // Both candidates now have history. Roll back the blocked one and keep the grant.
  const fallback = { ...request(2), markers: ['1111', '0010'], issuedAt: next.issuedAt };
  assert.equal(await issueNfc(db, fallback), 'created');
  assert.deepEqual(await counts(), { grants: 3, issued: 3, jobs: 3 });
});

for (const count of [2, 5]) {
  test(`L2: ${count} waiters recover after rollback of a competing reservation`, async t => {
    const first = await db.connect();
    try {
      await first.query('BEGIN');
      const starter = request(5);
      await first.query(`WITH g AS (INSERT INTO tap_grants (token_hash) VALUES ($1) RETURNING id)
        INSERT INTO sticker_issuances (tap_grant_id, user_id, gym_id, issued_at, dictionary_version, marker_bits)
        SELECT id, $2, $3, $4, 'v1', '0001' FROM g`, [starter.tokenHash, starter.userId, gymId, starter.issuedAt]);
      const rivals = Array.from({ length: count }, (_, i) => request(i));
      const pending = Promise.all(rivals.map(input => issueNfc(db, input).catch(error => error.code)));
      const deadline = Date.now() + 5000;
      while ((await first.query(`SELECT FROM pg_locks WHERE NOT granted
        AND transactionid = pg_current_xact_id()::xid`)).rowCount !== count) {
        assert.ok(Date.now() < deadline, 'all contenders must be blocked on this reservation');
        await sleep(10);
      }
      await first.query('ROLLBACK');
      const outcomes = await pending;
      t.diagnostic(outcomes.join(', '));
      assert.ok(outcomes.includes('retry'), 'PostgreSQL aborted a deadlock victim');
      assert.equal(outcomes.filter(value => value === 'created').length, 1);
      for (const [i, outcome] of outcomes.entries()) {
        if (outcome === 'created') continue;
        assert.ok(['retry', 'exhausted'].includes(outcome), outcome);
        assert.equal(await issueNfc(db, rivals[i]), 'exhausted');
      }
      assert.deepEqual(await counts(), { grants: 1, issued: 1, jobs: 1 });
      const saved = await db.query('SELECT user_id FROM sticker_issuances i JOIN print_jobs j ON j.issuance_id = i.id');
      assert.equal(saved.rows[0].user_id, rivals[outcomes.indexOf('created')].userId);
    } finally { first.release(true); }
  });
}

test('L2: two addresses for one member on the same Seoul day cannot issue twice', async () => {
  const later = { ...request(0, 1), markers: ['1111'], issuedAt: new Date('2027-08-31T14:59:59Z') };
  const inputs = [request(0), later];
  const outcomes = await Promise.all(inputs.map(input => issueNfc(db, input)));
  const winner = inputs[outcomes.indexOf('created')];
  assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 1 });
  assert.deepEqual(outcomes.sort(), ['created', 'duplicate']);
  for (const token of [0, 1]) assert.equal(await issueNfc(db, request(1, token)), 'used');
  const saved = await db.query('SELECT user_id FROM sticker_issuances i JOIN print_jobs j ON j.issuance_id = i.id');
  assert.deepEqual(saved.rows, [{ user_id: users[0] }]);
  assert.deepEqual(await jobRequests(), expectedJobs(winner));
});

test('L2: racing for the last pattern consumes both addresses for one member', async () => {
  // Either the member index or the pattern exclusion can notice the conflict first.
  for (let run = 0; run < 20; run++) {
    await db.query('TRUNCATE print_jobs, print_grant_uses, sticker_issuances, tap_grants');
    const outcomes = await Promise.all([0, 1].map(token => issueNfc(db, request(0, token))));
    assert.deepEqual(outcomes.sort(), ['created', 'duplicate']);
    assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 1 });
    for (const token of [0, 1]) assert.equal(await issueNfc(db, request(1, token)), 'used');
  }
});

test('L2: an ended pattern is still used history after six months', async () => {
  assert.equal(await issueNfc(db, request(0)), 'created');
  await db.query('UPDATE sticker_issuances SET ended_at = issued_at');
  const next = { ...request(1), markers: ['0010', '1111'], issuedAt: new Date('2028-03-01T00:00:00Z') };
  assert.equal(await issueNfc(db, next), 'created');
  const saved = await db.query('SELECT marker_bits FROM sticker_issuances WHERE user_id = $1', [next.userId]);
  assert.equal(saved.rows[0].marker_bits, '1111');
});

function retap(token: number) {
  return { ...request(0, token), markers: [], dictionaryVersion: 'v2', issuedAt: new Date(start + 100) };
}

async function claimedOriginal(tap = request(0)) {
  assert.equal(await issueNfc(db, tap), 'created');
  const { id } = (await db.query<{ id: string }>('SELECT id FROM print_jobs')).rows[0];
  const claimed = new Set([id]);
  return { claimed, wasClaimed: (jobId: string) => claimed.has(jobId) };
}

test('L2R: a claim without confirmation allows one job per retap until another is waiting', async () => {
  const initial = { ...request(0), issuedAt: new Date(start + 3) };
  const { claimed, wasClaimed } = await claimedOriginal(initial);
  const original = (await db.query('SELECT * FROM sticker_issuances')).rows;
  const next = retap(1);
  assert.equal(await issueNfc(db, next, wasClaimed), 'reprint');
  assert.equal(await issueNfc(db, retap(3), wasClaimed), 'duplicate');
  assert.deepEqual(await counts(), { grants: 3, issued: 1, jobs: 2 });
  const second = (await db.query('SELECT id FROM print_jobs WHERE reprint_grant_id IS NOT NULL')).rows[0];
  claimed.add(second.id);
  const again = { ...retap(2), issuedAt: new Date(start + 120) };
  assert.equal(await issueNfc(db, again, wasClaimed), 'reprint');
  for (const token of [0, 1, 2, 3]) {
    const replay = { ...retap(token), issuedAt: new Date(start + 170 + token) };
    assert.equal(await issueNfc(db, replay, wasClaimed), 'used');
  }
  assert.deepEqual((await db.query('SELECT * FROM sticker_issuances')).rows, original);
  assert.deepEqual(await counts(), { grants: 4, issued: 1, jobs: 3 });
  const jobs = await db.query(`SELECT j.issuance_id, uuid_extract_version(j.id) AS version, g.token_hash
    FROM print_jobs j JOIN print_grant_uses u ON u.tap_grant_id = j.reprint_grant_id
    JOIN tap_grants g ON g.id = u.tap_grant_id ORDER BY g.token_hash`);
  assert.deepEqual(jobs.rows, [1, 2].map(token => ({
    issuance_id: original[0].id, version: 7, token_hash: request(0, token).tokenHash })));
  assert.deepEqual(await jobRequests(), expectedJobs(initial, next, again));
});

test('L2R: twenty fresh addresses racing after one claim add only one job', async () => {
  const { wasClaimed } = await claimedOriginal();
  const taps = Array.from({ length: 20 }, (_, i) => ({
    ...retap(i + 1), issuedAt: new Date(start + 100 + i),
  }));
  const results = await Promise.all(taps.map(tap => issueNfc(db, tap, wasClaimed)));
  assert.equal(results.filter(r => r === 'reprint').length, 1);
  assert.equal(results.filter(r => r === 'duplicate').length, 19);
  assert.deepEqual(await counts(), { grants: 21, issued: 1, jobs: 2 });
  for (const tap of taps) {
    const later = { ...tap, issuedAt: new Date(start + 150) };
    assert.equal(await issueNfc(db, later, () => true), 'used');
  }
  assert.deepEqual(await jobRequests(), expectedJobs(request(0), taps[results.indexOf('reprint')]));
});

test('L2R: twenty retries of one fresh address reserve it only once', async () => {
  const { wasClaimed } = await claimedOriginal();
  const taps = Array.from({ length: 20 }, (_, i) => ({
    ...retap(1), issuedAt: new Date(start + 100 + i),
  }));
  const results = await Promise.all(taps.map(tap => issueNfc(db, tap, wasClaimed)));
  assert.equal(results.filter(r => r === 'reprint').length, 1);
  assert.equal(results.filter(r => r === 'used').length, 19);
  assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 2 });
  assert.deepEqual(await jobRequests(), expectedJobs(request(0), taps[results.indexOf('reprint')]));
});

test('L2R: a failed reprint rolls back the address and job together', async () => {
  const { wasClaimed } = await claimedOriginal();
  const original = await jobRequests();
  await db.query('ALTER TABLE print_jobs ADD CONSTRAINT fail_reprint CHECK (reprint_grant_id IS NULL)');
  try {
    await assert.rejects(issueNfc(db, retap(1), wasClaimed), { code: '23514', constraint: 'fail_reprint' });
    assert.deepEqual(await counts(), { grants: 1, issued: 1, jobs: 1 });
    assert.deepEqual(await jobRequests(), original);
  } finally { await db.query('ALTER TABLE print_jobs DROP CONSTRAINT fail_reprint'); }
  const retry = { ...retap(1), issuedAt: new Date(start + 139) };
  assert.equal(await issueNfc(db, retry, wasClaimed), 'reprint');
  assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 2 });
  assert.deepEqual(await jobRequests(), expectedJobs(request(0), retry));
});

test('L2R: only the matching member, gym and Seoul day can reuse the issuance', async () => {
  const { wasClaimed } = await claimedOriginal();
  const otherGym = (await db.query("INSERT INTO gyms (slug) VALUES ('reprint-gym') RETURNING id")).rows[0].id;
  const midnight = Date.parse('2027-08-31T15:00:00Z');
  for (const tap of [{ ...retap(1), userId: users[1] }, { ...retap(2), gymId: otherGym },
    { ...retap(3), issuedAt: new Date(midnight) }]) {
    assert.equal(await issueNfc(db, tap, wasClaimed), 'exhausted');
  }
  const sameDay = { ...retap(4), issuedAt: new Date(midnight - 1) };
  assert.equal(await issueNfc(db, sameDay, wasClaimed), 'reprint');
  assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 2 });
  assert.equal(await issueNfc(db, request(1, 5), wasClaimed), 'exhausted');
  const tomorrow = { ...request(0, 6), markers: ['1111'], issuedAt: new Date(midnight) };
  assert.equal(await issueNfc(db, tomorrow, wasClaimed), 'created');
  assert.deepEqual(await counts(), { grants: 3, issued: 2, jobs: 3 });
});

test('L2R: without a claim reader the new address is consumed without a job', async () => {
  const { wasClaimed } = await claimedOriginal();
  assert.equal(await issueNfc(db, retap(1)), 'duplicate');
  assert.equal(await issueNfc(db, retap(1), wasClaimed), 'used');
  assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 1 });
});

test('L2R: a tap cannot reprint an issuance waiting for its initial job', async () => {
  const tap = request(0);
  await db.query(`WITH g AS (INSERT INTO tap_grants (token_hash) VALUES ($1) RETURNING id)
    INSERT INTO sticker_issuances (tap_grant_id, user_id, gym_id, issued_at, dictionary_version, marker_bits)
    SELECT id, $2, $3, $4, 'v1', '0001' FROM g`, [tap.tokenHash, tap.userId, gymId, tap.issuedAt]);
  assert.equal(await issueNfc(db, retap(1), () => true), 'duplicate');
  assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 0 });
});

test('L2R: a delayed request waits for the issuance lock and sees a newer pending job', async () => {
  const { wasClaimed } = await claimedOriginal();
  const writer = await db.connect();
  try {
    await writer.query('BEGIN');
    await writer.query('SELECT FROM sticker_issuances FOR UPDATE');
    // UUID order is not insertion order. The later job deliberately sorts first.
    await writer.query(`WITH g AS (INSERT INTO tap_grants (token_hash) VALUES ($1) RETURNING id)
      INSERT INTO print_jobs (id, issuance_id, reprint_grant_id)
      SELECT uuidv7(interval '-1 day'), i.id, g.id FROM sticker_issuances i, g`, [request(0, 1).tokenHash]);
    const pending = issueNfc(db, retap(2), wasClaimed);
    const deadline = Date.now() + 5000;
    while (!(await writer.query(`SELECT FROM pg_locks WHERE NOT granted
      AND transactionid = pg_current_xact_id()::xid`)).rowCount) {
      assert.ok(Date.now() < deadline, 'the tap must wait for the locked issuance');
      await sleep(10);
    }
    await writer.query('COMMIT');
    assert.equal(await pending, 'duplicate');
    assert.deepEqual(await counts(), { grants: 3, issued: 1, jobs: 2 });
  } finally { writer.release(true); }
});

test('L2R: a terminated issuance cannot authorize a reprint or change the replacement', async () => {
  const { wasClaimed } = await claimedOriginal();
  await db.query('UPDATE sticker_issuances SET ended_at = issued_at');
  assert.equal(await issueNfc(db, retap(1), wasClaimed), 'exhausted');
  assert.equal(await issueNfc(db, { ...retap(1), markers: ['1111'] }, wasClaimed), 'created');
  assert.equal(await issueNfc(db, retap(2), wasClaimed), 'duplicate');
  assert.deepEqual((await db.query(`SELECT marker_bits, ended_at IS NOT NULL AS ended
    FROM sticker_issuances ORDER BY marker_bits`)).rows, [
    { marker_bits: '0001', ended: true }, { marker_bits: '1111', ended: false }]);
  assert.deepEqual(await counts(), { grants: 3, issued: 2, jobs: 2 });
});

test('L2R: a failed second reprint rolls back its grant without changing earlier jobs', async () => {
  const { wasClaimed } = await claimedOriginal();
  assert.equal(await issueNfc(db, retap(1), wasClaimed), 'reprint');
  const before = await jobRequests();
  await db.query('ALTER TABLE print_jobs ADD CONSTRAINT fail_next CHECK (false) NOT VALID');
  try {
    await assert.rejects(issueNfc(db, retap(2), () => true), { code: '23514', constraint: 'fail_next' });
    assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 2 });
    assert.deepEqual(await jobRequests(), before);
  } finally { await db.query('ALTER TABLE print_jobs DROP CONSTRAINT fail_next'); }
  assert.equal(await issueNfc(db, retap(3), () => true), 'reprint');
});
