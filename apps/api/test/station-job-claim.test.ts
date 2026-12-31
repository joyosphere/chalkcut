import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUIDv7 } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { after, before, beforeEach, test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { loopback } from './support/station-https.js';
import { trialStationAttempt } from '../nfc-checkin/station-attempt.js';
import { trialStationClaim } from '../nfc-checkin/station-job-claim.js';
import { issueNfc } from '../nfc-checkin/issuance.js';

const host = process.env.CHALKCUT_TEST_SOCKET ?? '';
if (!/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Private PostgreSQL fixture required');
const connect = (options?: string) => new pg.Pool({
  host, port: 5432, user: 'fixture', database: 'station_test', max: 20, options,
});
let db = connect();
after(() => db.end());
const secret = () => randomBytes(32).toString('hex');
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const token = secret();
const entry = { stationId: randomUUIDv7(), gymId: randomUUIDv7(), printerId: randomUUIDv7(), tokenHash: hash(token) };
function request(value = token) {
  const message = new IncomingMessage(new Socket());
  message.headersDistinct.authorization = [`Bearer ${value}`];
  Object.assign(message, { body: { gymId: randomUUIDv7(), printerId: randomUUIDv7() } });
  return message;
}

let gym: number, first: string, second: string;
before(async () => {
  assert.equal((await db.query('SHOW server_version_num')).rows[0].server_version_num, '180007');
  await db.query(readFileSync(new URL('../../nfc-checkin/station-trial.sql', import.meta.url), 'utf8'));
  gym = (await db.query("SELECT id FROM gyms WHERE slug = 'theclimb-seongsu'")).rows[0].id;
});

beforeEach(async () => {
  await db.query('TRUNCATE print_jobs, print_grant_uses, sticker_issuances, tap_grants');
  const jobs = [];
  for (const bits of ['0001', '1111']) {
    const userId = (await db.query('INSERT INTO users (id) VALUES (uuidv7()) RETURNING id')).rows[0].id;
    assert.equal(await issueNfc(db, { userId, gymId: gym, tokenHash: hash(secret()), markers: [bits],
      issuedAt: new Date(), dictionaryVersion: 'trial' }), 'created');
    const job = await db.query(`SELECT j.id, uuid_extract_version(j.id) AS version FROM print_jobs j
      JOIN sticker_issuances i ON i.id = j.issuance_id WHERE i.user_id = $1`, [userId]);
    assert.equal(job.rows[0].version, 7);
    jobs.push(job.rows[0].id);
  }
  [second, first] = jobs; // The server queue order is independent of UUID order.
  await db.query('TRUNCATE station_trial.gyms, station_trial.printers, station_trial.queue, station_trial.claims, station_trial.attempts');
  await db.query('INSERT INTO station_trial.gyms VALUES ($1, $2)', [entry.gymId, gym]);
  await db.query('INSERT INTO station_trial.printers VALUES ($1, $2)', [entry.printerId, entry.gymId]);
  await db.query('INSERT INTO station_trial.queue VALUES ($1, $3, 2), ($2, $3, 1)', [second, first, entry.printerId]);
});

const claim = (binding = entry) => trialStationClaim(db, () => [binding])(request());
const expected = () => ({ jobId: first, markerBits: '1111', dictionaryVersion: 'trial' });
const expectedSecond = () => ({ jobId: second, markerBits: '0001', dictionaryVersion: 'trial' });

test('E3S delivers jobs in queue order without reports until the queue is empty', async () => {
  assert.deepEqual(await claim(), expected());
  assert.deepEqual(await claim(), expectedSecond());
  assert.equal(await claim(), undefined);
});

test('E3S denies a wrong token before handing out a job', async () => {
  const receive = trialStationClaim(db, () => [entry]);
  assert.equal(await receive(request(secret())), 'denied');
  assert.deepEqual(await receive(request()), expected());
});

test('E3S denies expired credentials when the current registry drops them', async () => {
  let now = 9;
  const receive = trialStationClaim(db, () => now < 10 ? [entry] : []);
  assert.deepEqual(await receive(request()), expected());
  now = 10;
  assert.equal(await receive(request()), 'denied');
});

test('E3S denies the old token after rotation and accepts the replacement', async () => {
  const replacement = secret();
  let current = entry;
  const receive = trialStationClaim(db, () => [current]);
  assert.equal(await receive(request(replacement)), 'denied');
  assert.deepEqual(await receive(request()), expected());
  current = { ...entry, tokenHash: hash(replacement) };
  assert.equal(await receive(request()), 'denied');
  assert.deepEqual(await receive(request(replacement)), expectedSecond());
  assert.equal(await receive(request(replacement)), undefined);
});

test('E3S refuses another printer even with forged routing fields', async () => {
  const receive = trialStationClaim(db, () => [{ ...entry, printerId: randomUUIDv7() }]);
  assert.equal(await receive(Object.assign(request(), { body: { printerId: entry.printerId } })), undefined);
  assert.deepEqual(await claim(), expected());
});

test('E3S refuses a foreign registered gym on the same printer', async () => {
  assert.equal(await claim({ ...entry, gymId: randomUUIDv7() }), undefined);
  assert.deepEqual(await claim(), expected());
});

test('E3S refuses a missing mapping', async () => {
  await db.query('DELETE FROM station_trial.gyms');
  assert.equal(await claim(), undefined);
});

test('E3S refuses a mismatched ledger gym', async () => {
  await db.query('UPDATE station_trial.gyms SET ledger_id = ledger_id + 1');
  assert.equal(await claim(), undefined);
});

test('E3S commits the job and printer binding before returning', async () => {
  assert.deepEqual(await claim(), expected());
  assert.deepEqual((await db.query('SELECT * FROM station_trial.claims')).rows,
    [{ job_id: first, printer_id: entry.printerId, station_id: entry.stationId, gym_id: entry.gymId, ledger_id: gym }]);
});

test('E3S delivers once across twenty concurrent claims', async () => {
  await db.query('DELETE FROM station_trial.queue WHERE job_id = $1', [second]);
  const results = await Promise.all(Array.from({ length: 20 }, () => claim()));
  assert.deepEqual(results.filter(Boolean), [expected()]);
  assert.equal((await db.query('SELECT FROM station_trial.claims')).rowCount, 1);
});

test('E3S delivers both jobs exactly once across two concurrent claims and later requests', async t => {
  const writer = await db.connect();
  try {
    await writer.query('BEGIN');
    // Keep the first claim uncommitted until the second tries to insert the same job.
    t.mock.method(db, 'query', writer.query.bind(writer), { times: 1 });
    assert.deepEqual(await claim(), expected());
    const pending = claim();
    const deadline = Date.now() + 5000;
    while (!(await writer.query(`SELECT FROM pg_locks WHERE NOT granted
      AND transactionid = pg_current_xact_id()::xid`)).rowCount) {
      assert.ok(Date.now() < deadline, 'the second claim must wait for the first');
      await delay(10);
    }
    await writer.query('COMMIT');
    assert.equal(await pending, undefined);
  } finally { writer.release(true); }
  assert.deepEqual(await claim(), expectedSecond());
  assert.equal(await claim(), undefined);
});

test('E3S never repeats a lost response after restarting the receiver', async () => {
  await claim();
  await db.end();
  db = connect();
  assert.deepEqual(await claim(), expectedSecond());
  assert.equal(await claim(), undefined);
  assert.equal((await db.query('SELECT FROM station_trial.claims')).rowCount, 2);
});

test('E3S blocks a duplicate job even if reassigned to a different printer', async () => {
  assert.deepEqual(await claim(), expected());
  const other = randomUUIDv7();
  await db.query('INSERT INTO station_trial.printers VALUES ($1, $2)', [other, entry.gymId]);
  await db.query('UPDATE station_trial.queue SET printer_id = $1 WHERE job_id = $2', [other, first]);
  assert.equal(await claim({ ...entry, printerId: other }), undefined);
});

test('E3S does not consume jobs assigned to another printer', async () => {
  const other = randomUUIDv7();
  await db.query('INSERT INTO station_trial.printers VALUES ($1, $2)', [other, entry.gymId]);
  await db.query('UPDATE station_trial.queue SET printer_id = $1 WHERE job_id = $2', [other, first]);
  assert.deepEqual(await claim(), expectedSecond());
  assert.equal(await claim(), undefined);
  assert.deepEqual(await claim({ ...entry, printerId: other }), expected());
});

test('E3S returns no job when the claim cannot be stored', async () => {
  await db.query('ALTER TABLE station_trial.claims ADD CONSTRAINT fail_store CHECK (false)');
  try {
    await assert.rejects(claim(), { code: '23514', constraint: 'fail_store' });
    assert.equal((await db.query('SELECT FROM station_trial.claims')).rowCount, 0);
  } finally { await db.query('ALTER TABLE station_trial.claims DROP CONSTRAINT fail_store'); }
  assert.deepEqual(await claim(), expected());
});

test('E3S never skips an ended issuance at the head of the queue', async () => {
  await db.query(`UPDATE sticker_issuances SET ended_at = issued_at
    WHERE id = (SELECT issuance_id FROM print_jobs WHERE id = $1)`, [first]);
  assert.equal(await claim(), undefined);
});

test('E3S rejects ambiguous gym, printer, job and order assignments', async () => {
  const duplicate = async (sql: string) => assert.rejects(db.query(sql), { code: '23505' });
  await duplicate('INSERT INTO station_trial.gyms SELECT gym_id, ledger_id + 1 FROM station_trial.gyms');
  await duplicate('INSERT INTO station_trial.gyms SELECT uuidv7(), ledger_id FROM station_trial.gyms');
  await duplicate('INSERT INTO station_trial.printers SELECT printer_id, uuidv7() FROM station_trial.printers');
  await duplicate('INSERT INTO station_trial.queue SELECT job_id, uuidv7(), 1 FROM station_trial.queue');
  await duplicate('INSERT INTO station_trial.queue SELECT uuidv7(), printer_id, position FROM station_trial.queue');
});

test('E3S requires complete UUIDv7 assignments and explicit queue positions', async () => {
  for (const [table, values] of [['gyms', 'uuidv4(), 99'], ['printers', 'uuidv4(), uuidv7()'],
    ['queue', 'uuidv4(), uuidv7(), 1'], ['queue', "'00000000-0000-7000-c000-000000000000', uuidv7(), 1"]]) {
    await assert.rejects(db.query(`INSERT INTO station_trial.${table} VALUES (${values})`), { code: '23514' });
  }
  await assert.rejects(db.query('UPDATE station_trial.queue SET position = NULL'), { code: '23502' });
});

const report = (job: unknown = first, binding = entry) => trialStationAttempt(db, () => [binding])(request(), job);
const attempts = async () => (await db.query('SELECT * FROM station_trial.attempts')).rows;

async function protectedRows() {
  const tables = ['station_trial.claims', 'print_jobs', 'sticker_issuances', 'tap_grants', 'print_grant_uses'];
  return Promise.all(tables.map(async table =>
    (await db.query(`SELECT to_jsonb(t) AS data FROM ${table} t ORDER BY data`)).rows));
}

test('E3R records only the claimed job and preserves the ledger and next job', async () => {
  assert.deepEqual(await claim(), expected());
  const before = await protectedRows();
  assert.equal(await report(), 'recorded');
  assert.deepEqual(await attempts(), [{ job_id: first }]);
  assert.deepEqual(await protectedRows(), before);
  assert.deepEqual(await claim(), expectedSecond());
  assert.equal(await claim(), undefined);
});

test('E3R denies unclaimed and unknown jobs', async () => {
  assert.equal(await report(), 'denied');
  await claim();
  assert.equal(await report(second), 'denied');
  assert.equal(await report(randomUUIDv7()), 'denied');
  assert.deepEqual(await attempts(), []);
});

test('E3R denies a different station even on the same printer', async () => {
  await claim();
  assert.equal(await report(first, { ...entry, stationId: randomUUIDv7() }), 'denied');
  assert.deepEqual(await attempts(), []);
});

test('E3R denies a foreign claimed job and accepts its own', async () => {
  await claim();
  const other = secret();
  const peer = { ...entry, printerId: randomUUIDv7(), stationId: randomUUIDv7(), tokenHash: hash(other) };
  const current = () => [entry, peer];
  await db.query('INSERT INTO station_trial.printers VALUES ($1, $2)', [peer.printerId, peer.gymId]);
  await db.query('UPDATE station_trial.queue SET printer_id = $1 WHERE job_id = $2', [peer.printerId, second]);
  assert.deepEqual(await trialStationClaim(db, current)(request(other)),
    { jobId: second, markerBits: '0001', dictionaryVersion: 'trial' });
  const send = trialStationAttempt(db, current);
  assert.equal(await send(request(), second), 'denied');
  assert.equal(await send(request(other), first), 'denied');
  assert.equal(await send(request(other), second), 'recorded');
  assert.deepEqual(await attempts(), [{ job_id: second }]);
});

test('E3R rechecks the registry after expiry, revocation, ambiguity and token rotation', async () => {
  await claim();
  let current = [entry];
  const send = trialStationAttempt(db, () => current);
  assert.equal(await send(request(secret()), first), 'denied');
  current = [];
  assert.equal(await send(request(), first), 'denied');
  current = [entry, { ...entry, tokenHash: hash(secret()) }];
  assert.equal(await send(request(), first), 'denied');
  const replacement = secret();
  current = [{ ...entry, tokenHash: hash(replacement) }];
  assert.equal(await send(request(), first), 'denied');
  assert.deepEqual(await attempts(), []);
  assert.equal(await send(request(replacement), first), 'recorded');
});

test('E3R rejects noncanonical or incomplete UUIDv7 job IDs before SQL', async () => {
  await claim();
  const readOnly = connect('-c default_transaction_read_only=on');
  try {
    const send = trialStationAttempt(readOnly, () => [entry]);
    for (const id of ['A' + first.slice(1), first.replaceAll('-', ''), first.slice(0, -1), first + '\n',
      first.slice(0, 14) + '4' + first.slice(15), first.slice(0, 19) + 'c' + first.slice(20), [first], null]) {
      assert.equal(await send(request(), id), 'denied');
    }
  } finally { await readOnly.end(); }
  assert.deepEqual(await attempts(), []);
});

test('E3R denies changed registered printer and gym bindings', async () => {
  await claim();
  assert.equal(await report(first, { ...entry, printerId: randomUUIDv7() }), 'denied');
  assert.equal(await report(first, { ...entry, gymId: randomUUIDv7() }), 'denied');
  assert.deepEqual(await attempts(), []);
});

test('E3R rejects a coordinated gym reassignment after claim', async () => {
  await claim();
  const gymId = randomUUIDv7();
  await db.query('UPDATE station_trial.printers SET gym_id = $1', [gymId]);
  await db.query('UPDATE station_trial.gyms SET gym_id = $1', [gymId]);
  assert.equal(await report(first, { ...entry, gymId }), 'denied');
  assert.deepEqual(await attempts(), []);
});

for (const change of ['DELETE FROM station_trial.gyms', 'DELETE FROM station_trial.printers',
  'DELETE FROM station_trial.queue', 'UPDATE station_trial.queue SET printer_id = uuidv7()',
  'UPDATE station_trial.gyms SET ledger_id = ledger_id + 1']) {
  test(`E3R denies mapping drift: ${change}`, async () => {
    await claim();
    await db.query(change);
    assert.equal(await report(), 'denied');
    assert.deepEqual(await attempts(), []);
  });
}

test('E3R records once across twenty concurrent reports', async () => {
  await claim();
  const before = await protectedRows();
  const results = await Promise.all(Array.from({ length: 20 }, () => report()));
  assert.equal(results.filter(result => result === 'recorded').length, 1);
  assert.deepEqual(await attempts(), [{ job_id: first }]);
  assert.deepEqual(await protectedRows(), before);
});

test('E3R propagates storage failure without consuming the report or releasing the claim', async () => {
  await claim();
  const before = await protectedRows();
  const readOnly = connect('-c default_transaction_read_only=on');
  try {
    await assert.rejects(trialStationAttempt(readOnly, () => [entry])(request(), first), { code: '25006' });
  } finally { await readOnly.end(); }
  assert.deepEqual(await attempts(), []);
  assert.deepEqual(await protectedRows(), before);
  assert.equal(await report(), 'recorded');
});

test('E3R preserves the first receipt after response loss and receiver restart', async () => {
  await claim();
  const before = await protectedRows();
  await report();
  await db.end();
  db = connect();
  assert.deepEqual(await attempts(), [{ job_id: first }]);
  assert.equal(await report(), 'denied');
  assert.deepEqual(await attempts(), [{ job_id: first }]);
  assert.deepEqual(await protectedRows(), before);
  assert.deepEqual(await claim(), expectedSecond());
  assert.equal(await claim(), undefined);
});

test('E3R snapshots both gym keys at claim time', async () => {
  await claim();
  const [saved] = (await db.query('SELECT * FROM station_trial.claims')).rows;
  assert.deepEqual([saved.gym_id, saved.ledger_id], [entry.gymId, gym]);
});

test('E3R denies printer reassignment to another gym', async () => {
  await claim();
  await db.query('UPDATE station_trial.printers SET gym_id = uuidv7()');
  assert.equal(await report(), 'denied');
  assert.deepEqual(await attempts(), []);
});

const receivePath = '/trial/claim';
const reportPath = () => '/trial/attempt/' + first;
const openStation = (t: TestContext, current = () => [entry], pool = db) =>
  loopback(t, pool, current, token);

test('E3H refuses untrusted TLS before a claim', async t => {
  const { send } = await openStation(t);
  await assert.rejects(send(receivePath, { ca: '' }), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  assert.equal((await db.query('SELECT FROM station_trial.claims')).rowCount, 0);
});

const empty = (status: number) => ({ status, text: '', cache: 'no-store', type: undefined });

test('E3H hands out only one JSON job across concurrent claims', async t => {
  await db.query('DELETE FROM station_trial.queue WHERE job_id = $1', [second]);
  const { send } = await openStation(t);
  const replies = await Promise.all(Array.from({ length: 10 }, () => send(receivePath)));
  const jobs = replies.filter(reply => reply.status === 200);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].type, 'application/json');
  assert.equal(jobs[0].cache, 'no-store');
  assert.deepEqual(JSON.parse(jobs[0].text), expected());
  for (const reply of replies.filter(r => r !== jobs[0])) assert.deepEqual(reply, empty(204));
  assert.equal((await db.query('SELECT FROM station_trial.claims')).rowCount, 1);
});

test('E3H acknowledges one concurrent receipt and preserves the claim', async t => {
  await claim();
  const before = await protectedRows();
  const { send } = await openStation(t);
  const replies = await Promise.all(Array.from({ length: 10 }, () => send(reportPath())));
  assert.deepEqual(replies.filter(reply => reply.status === 204), [empty(204)]);
  for (const reply of replies.filter(r => r.status !== 204)) assert.deepEqual(reply, empty(403));
  assert.deepEqual(await attempts(), [{ job_id: first }]);
  assert.deepEqual(await protectedRows(), before);
});

test('E3H denies a report for an unclaimed job', async t => {
  const { send } = await openStation(t);
  assert.deepEqual(await send(reportPath()), empty(403));
  assert.deepEqual(await attempts(), []);
});

test('E3H checks the current registry for both requests', async t => {
  let active = false;
  const { send } = await openStation(t, () => active ? [entry] : []);
  assert.deepEqual(await send(receivePath), empty(403));
  active = true;
  assert.equal((await send(receivePath)).status, 200);
  active = false;
  assert.deepEqual(await send(reportPath()), empty(403));
  assert.deepEqual(await attempts(), []);
  active = true;
  assert.deepEqual(await send(reportPath()), empty(204));
});

for (const action of ['claim', 'attempt']) {
  const path = () => action === 'claim' ? receivePath : reportPath();
  const prepare = async () => {
    if (action === 'attempt') await claim();
    return protectedRows();
  };

  test(`E3H rejects invalid ${action} syntax before authorization`, async t => {
    const before = await prepare();
    let reads = 0;
    const { send, auth } = await openStation(t, () => { reads++; return [entry]; });
    for (const url of [path() + '/', path() + '?token=x', '/other/../' + path().slice(1),
      '/trial/attempt/' + first.toUpperCase(), '/trial/attempt/' + first.slice(0, 14) + '4' + first.slice(15)]) {
      assert.deepEqual(await send(url), empty(400));
    }
    assert.deepEqual(await send(path(), { method: 'GET' }), empty(400));
    assert.deepEqual(await send(path(), { body: 'x' }), empty(400));
    assert.deepEqual(await send(path(), { headers: { authorization: auth, 'transfer-encoding': 'chunked' },
      body: 'x' }), empty(400));
    assert.equal(reads, 0);
    assert.deepEqual(await protectedRows(), before);
    assert.deepEqual(await attempts(), []);
  });

  test(`E3H rejects missing and ambiguous ${action} credentials`, async t => {
    const before = await prepare();
    const { send, auth } = await openStation(t);
    const duplicate = (padding: number) => ['Host', 'localhost', 'Content-Length', '0', 'authorization', auth,
      ...Array.from({ length: padding }, () => ['x', 'a']).flat(), 'Authorization', auth];
    for (const headers of [{ cookie: auth }, { authorization: 'Bearer ' + secret() },
      { authorization: auth + ', ' + auth }, duplicate(0), duplicate(2000)]) {
      assert.deepEqual(await send(path(), { headers }), empty(403));
    }
    assert.deepEqual(await protectedRows(), before);
    assert.deepEqual(await attempts(), []);
  });

  test(`E3H returns a generic error on ${action} storage failure`, async t => {
    const before = await prepare();
    const readOnly = connect('-c default_transaction_read_only=on');
    t.after(() => readOnly.end());
    const { send, server } = await openStation(t, () => [entry], readOnly);
    const log = t.mock.method(console, 'error', () => {});
    // The wire body must be empty. Also guard against logging an attached request body.
    const body = { member: randomUUIDv7() };
    server.prependOnceListener('request', req => Object.assign(req, { body }));
    assert.deepEqual(await send(path()), empty(500));
    assert.deepEqual(await protectedRows(), before);
    assert.deepEqual(await attempts(), []);
    assert.equal(log.mock.callCount(), 1);
    const args = log.mock.calls[0].arguments;
    for (const value of [token, entry.tokenHash, body.member, first]) {
      assert.equal(JSON.stringify(args).includes(value), false, 'sensitive value in storage log');
    }
    assert.deepEqual(args, [JSON.stringify({ route: '/trial/' + action, error: 'DatabaseError' })]);
  });

  test(`E3H delivers the next job after losing the ${action} response and reopening the server`, async t => {
    await prepare();
    const { server, send } = await openStation(t);
    server.prependOnceListener('request', (_, res) => {
      t.mock.method(res, 'end', () => res.destroy());
    });
    await assert.rejects(send(path()), { code: 'ECONNRESET' });
    await new Promise<void>(resolve => server.close(() => resolve()));
    const next = await openStation(t);
    assert.deepEqual((await db.query('SELECT job_id FROM station_trial.claims')).rows, [{ job_id: first }]);
    const reply = await next.send(receivePath);
    assert.equal(reply.status, 200);
    assert.deepEqual(JSON.parse(reply.text), expectedSecond());
    if (action === 'attempt') assert.deepEqual(await next.send(reportPath()), empty(403));
    assert.deepEqual(await attempts(), action === 'claim' ? [] : [{ job_id: first }]);
    assert.deepEqual(await next.send(receivePath), empty(204));
  });
}

test('E3H parser errors precede the no-store request handler', async t => {
  const { send, server } = await openStation(t);
  const received = t.mock.fn();
  server.on('request', received);
  const headers = ['Host', 'localhost', 'Content-Length', '0', 'Content-Length', '0'];
  const reply = await send(receivePath, { headers });
  assert.equal(reply.status, 400);
  assert.equal(reply.cache, undefined);
  assert.equal(received.mock.callCount(), 0);
});
