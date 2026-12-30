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
    ...request(i % 2, 0), touchedAt: start, issuedAt: new Date(start + 1 + i),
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

function retap(token: number, touchedAt = start + 20) {
  return { ...request(0, token), markers: [], dictionaryVersion: 'v2', touchedAt, issuedAt: new Date(start + 100) };
}

async function printedOriginal(tap = request(0)) {
  assert.equal(await issueNfc(db, tap), 'created');
  const { id } = (await db.query<{ id: string }>('SELECT id FROM print_jobs')).rows[0];
  return { jobId: id, status: 'printed' as const, completedAt: start + 10 };
}

test('L2R: fresh taps after successive successes keep the original without a new pattern', async () => {
  const initial = { ...request(0), touchedAt: start, issuedAt: new Date(start + 3) };
  const first = await printedOriginal(initial);
  const original = (await db.query('SELECT * FROM sticker_issuances')).rows;
  const next = retap(1);
  assert.equal(await issueNfc(db, next, () => first), 'reprint');
  const second = (await db.query('SELECT id FROM print_jobs WHERE reprint_grant_id IS NOT NULL')).rows[0];
  const read = (id: string) => id === first.jobId ? first : { ...first, jobId: second.id, completedAt: start + 110 };
  const again = { ...retap(2, start + 111), issuedAt: new Date(start + 120) };
  assert.equal(await issueNfc(db, again, read), 'reprint');
  for (const token of [0, 1, 2]) {
    const replay = { ...retap(token, start + 150), issuedAt: new Date(start + 170 + token) };
    assert.equal(await issueNfc(db, replay, read), 'used');
  }
  assert.deepEqual((await db.query('SELECT * FROM sticker_issuances')).rows, original);
  assert.deepEqual(await counts(), { grants: 3, issued: 1, jobs: 3 });
  const jobs = await db.query(`SELECT j.issuance_id, uuid_extract_version(j.id) AS version, g.token_hash
    FROM print_jobs j JOIN print_grant_uses u ON u.tap_grant_id = j.reprint_grant_id
    JOIN tap_grants g ON g.id = u.tap_grant_id ORDER BY g.token_hash`);
  assert.deepEqual(jobs.rows, [1, 2].map(token => ({
    issuance_id: original[0].id, version: 7, token_hash: request(0, token).tokenHash })));
  assert.deepEqual(await jobRequests(), expectedJobs(initial, next, again));
});

test('L2R: twenty fresh addresses racing on one success add only one job', async () => {
  const first = await printedOriginal();
  const taps = Array.from({ length: 20 }, (_, i) => ({
    ...retap(i + 1), issuedAt: new Date(start + 100 + i),
  }));
  const results = await Promise.all(taps.map(tap => issueNfc(db, tap, () => first)));
  assert.equal(results.filter(r => r === 'reprint').length, 1);
  assert.equal(results.filter(r => r === 'duplicate').length, 19);
  assert.deepEqual(await counts(), { grants: 21, issued: 1, jobs: 2 });
  const pending = (await db.query('SELECT id FROM print_jobs WHERE reprint_grant_id IS NOT NULL')).rows[0];
  for (const tap of taps) {
    const later = { ...tap, touchedAt: start + 130, issuedAt: new Date(start + 150) };
    assert.equal(await issueNfc(db, later,
      id => id === first.jobId ? first : { ...first, jobId: pending.id, completedAt: start + 120 }), 'used');
  }
  assert.deepEqual(await jobRequests(), expectedJobs(request(0), taps[results.indexOf('reprint')]));
});

test('L2R: twenty retries of one fresh address reserve it only once', async () => {
  const first = await printedOriginal();
  const taps = Array.from({ length: 20 }, (_, i) => ({
    ...retap(1), issuedAt: new Date(start + 100 + i),
  }));
  const results = await Promise.all(taps.map(tap => issueNfc(db, tap, () => first)));
  assert.equal(results.filter(r => r === 'reprint').length, 1);
  assert.equal(results.filter(r => r === 'used').length, 19);
  assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 2 });
  assert.deepEqual(await jobRequests(), expectedJobs(request(0), taps[results.indexOf('reprint')]));
});

test('L2R: a failed reprint rolls back the address and job together', async () => {
  const first = await printedOriginal();
  const original = await jobRequests();
  await db.query('ALTER TABLE print_jobs ADD CONSTRAINT fail_reprint CHECK (reprint_grant_id IS NULL)');
  try {
    await assert.rejects(issueNfc(db, retap(1), () => first), { code: '23514', constraint: 'fail_reprint' });
    assert.deepEqual(await counts(), { grants: 1, issued: 1, jobs: 1 });
    assert.deepEqual(await jobRequests(), original);
  } finally { await db.query('ALTER TABLE print_jobs DROP CONSTRAINT fail_reprint'); }
  const retry = { ...retap(1), issuedAt: new Date(start + 139) };
  assert.equal(await issueNfc(db, retry, () => first), 'reprint');
  assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 2 });
  assert.deepEqual(await jobRequests(), expectedJobs(request(0), retry));
});

test('L2R: only the matching member, gym and Seoul day can reuse the issuance', async () => {
  const first = await printedOriginal();
  const otherGym = (await db.query("INSERT INTO gyms (slug) VALUES ('reprint-gym') RETURNING id")).rows[0].id;
  const midnight = Date.parse('2027-08-31T15:00:00Z');
  for (const tap of [{ ...retap(1), userId: users[1] }, { ...retap(2), gymId: otherGym },
    { ...retap(3, midnight), issuedAt: new Date(midnight) }]) {
    assert.equal(await issueNfc(db, tap, () => first), 'exhausted');
  }
  const sameDay = { ...retap(4, midnight - 1), issuedAt: new Date(midnight - 1) };
  assert.equal(await issueNfc(db, sameDay, () => first), 'reprint');
  assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 2 });
});

for (const status of ['pending', 'unknown', 'unsent', 'missing'] as const) {
  test(`L2R: ${status} evidence consumes the tap without a job even if retried after success`, async () => {
    const first = await printedOriginal();
    const read = () => status === 'missing' ? undefined : { ...first, status };
    assert.equal(await issueNfc(db, retap(1), read), 'duplicate');
    assert.equal(await issueNfc(db, retap(1), () => first), 'used');
    assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 1 });
  });
}

test('L2R: a tap cannot reprint an issuance waiting for its initial job', async () => {
  const tap = request(0);
  await db.query(`WITH g AS (INSERT INTO tap_grants (token_hash) VALUES ($1) RETURNING id)
    INSERT INTO sticker_issuances (tap_grant_id, user_id, gym_id, issued_at, dictionary_version, marker_bits)
    SELECT id, $2, $3, $4, 'v1', '0001' FROM g`, [tap.tokenHash, tap.userId, gymId, tap.issuedAt]);
  assert.equal(await issueNfc(db, retap(1), () => undefined), 'duplicate');
  assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 0 });
});

test('L2R: success from a different job cannot authorize this tap', async () => {
  const first = await printedOriginal();
  const other = (await db.query('SELECT uuidv7() AS id')).rows[0];
  assert.equal(await issueNfc(db, retap(1), () => ({ ...first, jobId: other.id })), 'duplicate');
  assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 1 });
});

test('L2R: a delayed request waits for the issuance lock and sees a newer pending job', async () => {
  const first = await printedOriginal();
  const writer = await db.connect();
  try {
    await writer.query('BEGIN');
    await writer.query('SELECT FROM sticker_issuances FOR UPDATE');
    // UUID order is not insertion order. The later job deliberately sorts first.
    await writer.query(`WITH g AS (INSERT INTO tap_grants (token_hash) VALUES ($1) RETURNING id)
      INSERT INTO print_jobs (id, issuance_id, reprint_grant_id)
      SELECT uuidv7(interval '-1 day'), i.id, g.id FROM sticker_issuances i, g`, [request(0, 1).tokenHash]);
    const pending = issueNfc(db, retap(2), id => id === first.jobId ? first : undefined);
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
  const first = await printedOriginal();
  await db.query('UPDATE sticker_issuances SET ended_at = issued_at');
  assert.equal(await issueNfc(db, retap(1), () => first), 'exhausted');
  assert.equal(await issueNfc(db, { ...retap(1), markers: ['1111'] }, () => first), 'created');
  assert.equal(await issueNfc(db, retap(2, start + 100), () => first), 'duplicate');
  assert.deepEqual((await db.query(`SELECT marker_bits, ended_at IS NOT NULL AS ended
    FROM sticker_issuances ORDER BY marker_bits`)).rows, [
    { marker_bits: '0001', ended: true }, { marker_bits: '1111', ended: false }]);
  assert.deepEqual(await counts(), { grants: 3, issued: 2, jobs: 2 });
});

for (const [name, touch, completion] of [
  ['early contact with delayed processing', 9, 10],
  ['contact at the exact completion time', 10, 10],
  ['contact after the request', 101, 10],
  ['missing contact time', undefined, 10],
  ['invalid contact time', Number.NaN, 10],
  ['completion before issuance', 20, -1],
  ['invalid completion time', 20, Number.NaN],
] as const) {
  test(`L2R: ${name} consumes only the address`, async () => {
    const first = await printedOriginal();
    const tap = { ...retap(1), touchedAt: touch === undefined ? undefined : start + touch };
    assert.equal(await issueNfc(db, tap, () => ({ ...first, completedAt: start + completion })), 'duplicate');
    assert.equal(await issueNfc(db, retap(1), () => first), 'used');
    assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 1 });
  });
}

test('L2R: a delayed tap must follow the latest successful reprint too', async () => {
  const first = await printedOriginal();
  assert.equal(await issueNfc(db, retap(1), () => first), 'reprint');
  const second = (await db.query('SELECT id FROM print_jobs WHERE reprint_grant_id IS NOT NULL')).rows[0];
  const read = (id: string) => id === first.jobId ? first : { ...first, jobId: second.id, completedAt: start + 110 };
  const delayed = { ...retap(2, start + 109), issuedAt: new Date(start + 120) };
  assert.equal(await issueNfc(db, delayed, read), 'duplicate');
  assert.deepEqual(await counts(), { grants: 3, issued: 1, jobs: 2 });
});

for (const [ms, expected] of [[99, 'duplicate'], [100, 'reprint'], [110, 'reprint'], [115, 'duplicate']] as const) {
  test(`L5: completion at +${ms} ms for a +100 ms reprint before a +115 ms tap`, async () => {
    const first = await printedOriginal();
    assert.equal(await issueNfc(db, retap(1), () => first), 'reprint');
    const { rows: [second] } = await db.query('SELECT id FROM print_jobs WHERE reprint_grant_id IS NOT NULL');
    const read = (id: string) => id === first.jobId ? first : { ...first, jobId: second.id, completedAt: start + ms };
    const next = { ...retap(2, start + 115), issuedAt: new Date(start + 120) };
    assert.equal(await issueNfc(db, next, read), expected);
    assert.equal(await issueNfc(db, next, read), 'used');
    const added = expected === 'reprint' ? [next] : [];
    assert.deepEqual(await counts(), { grants: 3, issued: 1, jobs: 2 + added.length });
    assert.deepEqual(await jobRequests(), expectedJobs(request(0), retap(1), ...added));
  });
}

for (const [name, requestedAt, expected] of [
  ['legacy', null, 'reprint'], ['before issuance', new Date(start - 1), 'duplicate'],
  ['after completion', new Date(start + 11), 'duplicate'], ['infinite', 'infinity', 'duplicate'],
  ['negative infinity', '-infinity', 'duplicate'], ['outside Date range', '290000-01-01', 'duplicate'],
] as const) {
  test(`L5: initial request time ${name} with a matching success`, async () => {
    const first = await printedOriginal();
    await db.query('UPDATE print_jobs SET requested_at = $1 WHERE id = $2', [requestedAt, first.jobId]);
    assert.equal(await issueNfc(db, retap(1), () => first), expected);
    assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: expected === 'reprint' ? 2 : 1 });
  });
}

for (const [name, requestedAt] of [['legacy', null], ['early completion', new Date(start + 100)]] as const) {
  test(`L5: ${name} on an older reprint blocks a new job regardless of UUID order`, async () => {
    const first = await printedOriginal();
    const completed = new Map([[first.jobId, first]]);
    for (const [token, time, offset] of [[1, requestedAt, 99], [2, new Date(start + 120), 125]] as const) {
      const { rows: [job] } = await db.query(`WITH g AS (INSERT INTO tap_grants (token_hash) VALUES ($1) RETURNING id)
        INSERT INTO print_jobs (id, issuance_id, reprint_grant_id, requested_at)
        SELECT uuidv7($2::interval), i.id, g.id, $3 FROM sticker_issuances i, g RETURNING id`,
      [request(0, token).tokenHash, token === 1 ? '1 day' : '-1 day', time]);
      completed.set(job.id, { ...first, jobId: job.id, completedAt: start + offset });
    }
    const original = await jobRequests();
    const next = { ...retap(3, start + 130), issuedAt: new Date(start + 140) };
    assert.equal(await issueNfc(db, next, jobId => completed.get(jobId)), 'duplicate');
    assert.deepEqual(await counts(), { grants: 4, issued: 1, jobs: 3 });
    assert.deepEqual(await jobRequests(), original);
  });
}

const idle = () => ({ ready: true, queueEmpty: true });
function laterTap(token: number, offset = 111) {
  return { ...retap(token, start + offset), issuedAt: new Date(start + 150) };
}

async function priorReprint() {
  const first = await printedOriginal();
  assert.equal(await issueNfc(db, retap(1), () => first), 'reprint');
  const { rows: [{ id: jobId }] } = await db.query<{ id: string }>('SELECT id FROM print_jobs WHERE reprint_grant_id IS NOT NULL');
  const lost = { jobId, status: 'unknown' as const, responseLostAt: start + 110 };
  const read = (id: string) => id === first.jobId ? first : id === jobId ? lost : undefined;
  return { first, lost, read };
}

test('L6: one new job survives racing taps after a lost reprint response', async () => {
  const { read } = await priorReprint();
  const original = (await db.query('SELECT * FROM sticker_issuances')).rows;
  const taps = [laterTap(2), laterTap(3, 112)];
  const results = await Promise.all(taps.map(tap => issueNfc(db, tap, read, idle)));
  const winner = taps[results.indexOf('reprint')];
  assert.deepEqual([...results].sort(), ['duplicate', 'reprint']);
  for (const tap of taps) assert.equal(await issueNfc(db, tap, read, idle), 'used');
  assert.equal(await issueNfc(db, { ...laterTap(4, 200), issuedAt: new Date(start + 220) }, read, idle), 'duplicate');
  assert.deepEqual(await counts(), { grants: 5, issued: 1, jobs: 3 });
  assert.deepEqual((await db.query('SELECT * FROM sticker_issuances')).rows, original);
  assert.deepEqual(await jobRequests(), expectedJobs(request(0), retap(1), winner));
  const saved = await db.query(`SELECT j.issuance_id, uuid_extract_version(j.id) AS version FROM print_jobs j
    JOIN tap_grants g ON j.reprint_grant_id = g.id WHERE g.token_hash = $1`, [winner.tokenHash]);
  assert.deepEqual(saved.rows, [{ issuance_id: original[0].id, version: 7 }]);
});

test('L6: only a confirmed first print and an identified loss allow a fresh tap', async () => {
  const { first, lost, read } = await priorReprint();
  let token = 2;
  for (const status of ['unknown', 'pending', 'unsent'] as const) {
    const initial = { jobId: first.jobId, status };
    assert.equal(await issueNfc(db, laterTap(token++), id => id === first.jobId ? initial : lost, idle), 'duplicate', status);
    assert.equal(await issueNfc(db, laterTap(token++), id => id === first.jobId ? first : { jobId: id, status }, idle),
      'duplicate', status);
  }
  assert.equal(await issueNfc(db, laterTap(token++), jobId => ({ ...lost, jobId }), idle), 'duplicate');
  for (const invalid of [undefined, { ...lost, jobId: first.jobId }, { ...lost, responseLostAt: start + 99 },
    { ...lost, responseLostAt: NaN }, { ...first, jobId: lost.jobId, completedAt: start + 99 }]) {
    assert.equal(await issueNfc(db, laterTap(token++), id => id === first.jobId ? first : invalid, idle), 'duplicate');
  }
  assert.equal(await issueNfc(db, laterTap(token), read, idle), 'reprint');
});

for (const scenario of ['lost response', 'legacy success'] as const) {
  test(`L6: ${scenario} requires current printer evidence and a later contact`, async () => {
    const { first, lost, read } = await priorReprint();
    const legacy = scenario === 'legacy success';
    let token = 2;
    if (legacy) {
      await db.query('UPDATE print_jobs SET requested_at = NULL WHERE id = $1', [lost.jobId]);
      for (const completedAt of [start - 1, NaN, start + 110.5]) {
        const invalid = { ...first, jobId: lost.jobId, completedAt };
        assert.equal(await issueNfc(db, laterTap(token++), id => id === first.jobId ? first : invalid, idle), 'duplicate');
      }
    }
    const result = (id: string) => legacy && id === lost.jobId
      ? { ...first, jobId: id, completedAt: start + 110 } : read(id);
    for (const state of [undefined, {}, { ready: false, queueEmpty: true }, { queueEmpty: true },
      { ready: true, queueEmpty: false }, { ready: true }]) {
      const blocked = laterTap(token++);
      assert.equal(await issueNfc(db, blocked, result, () => state), 'duplicate', JSON.stringify(state));
      assert.equal(await issueNfc(db, blocked, result, idle), 'used');
    }
    for (const offset of [99, 100, 109, 110]) {
      assert.equal(await issueNfc(db, laterTap(token++, offset), result, idle), 'duplicate', String(offset));
    }
    assert.equal(await issueNfc(db, laterTap(token), result, idle), 'reprint');
    assert.deepEqual(await counts(), { grants: token + 1, issued: 1, jobs: 3 });
    const saved = await db.query('SELECT requested_at FROM print_jobs WHERE id = $1', [lost.jobId]);
    assert.deepEqual(saved.rows, [{ requested_at: legacy ? null : new Date(start + 100) }]);
  });
}

test('L6: a failed replacement job rolls back its grant without changing earlier jobs', async () => {
  const { read } = await priorReprint();
  const before = await jobRequests();
  await db.query('ALTER TABLE print_jobs ADD CONSTRAINT fail_next CHECK (false) NOT VALID');
  try {
    await assert.rejects(issueNfc(db, laterTap(2), read, idle), { code: '23514', constraint: 'fail_next' });
    assert.deepEqual(await counts(), { grants: 2, issued: 1, jobs: 2 });
    assert.deepEqual(await jobRequests(), before);
  } finally { await db.query('ALTER TABLE print_jobs DROP CONSTRAINT fail_next'); }
  assert.equal(await issueNfc(db, laterTap(3), read, idle), 'reprint');
});

test('L6: a lost response cannot hide another job even if the newer UUID sorts first', async () => {
  const { first, read } = await priorReprint();
  const { rows: [job] } = await db.query(`WITH g AS (INSERT INTO tap_grants (token_hash) VALUES ($1) RETURNING id)
    INSERT INTO print_jobs (id, issuance_id, reprint_grant_id, requested_at)
    SELECT uuidv7(interval '-1 day'), i.id, g.id, $2 FROM sticker_issuances i, g RETURNING id`,
  [request(0, 2).tokenHash, new Date(start + 120)]);
  for (const [token, other] of [[3, { jobId: job.id, status: 'pending' }],
    [4, { ...first, jobId: job.id, completedAt: start + 119 }],
    [5, { ...first, jobId: job.id, completedAt: start + 125 }]] as const) {
    const result = (id: string) => id === job.id ? other : read(id);
    assert.equal(await issueNfc(db, laterTap(token, 130), result, idle), token === 5 ? 'reprint' : 'duplicate');
  }
  assert.deepEqual(await counts(), { grants: 6, issued: 1, jobs: 4 });
});
