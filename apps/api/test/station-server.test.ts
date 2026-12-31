import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { test, type TestContext } from 'node:test';

import pg from 'pg';
const token = 'ab'.repeat(32);
const hash = createHash('sha256').update(token).digest('hex');
const markers = ['001101100111110100001010011101101000', '101010'.repeat(6), '011010'.repeat(6)];
const args = markers.flatMap(bits => ['--marker', bits]);
const entry = import.meta.dirname + '/station-server.js';

function launch(t: TestContext, flags = args, env = {}, input = hash, corrupt = '', live: boolean | 'single' = false) {
  const inject = corrupt || live === 'single' ? ['--input-type=module', '-e', `
    const { seed, start } = await import(process.argv[1]);
    await start(async (db, options) => {
      if (${live === 'single'}) Object.assign(db.options, { max: 1, connectionTimeoutMillis: 1500 });
      const batch = await seed(db, options);
      if (${!!corrupt}) await db.query(${JSON.stringify(corrupt)});
      return batch;
    });`] : [];
  const child = spawn(process.execPath, [...inject, entry, ...flags], { env: { PATH: process.env.PATH, ...env } });
  const closed = once(child, 'close');
  t.after(async () => { child.kill(); await closed; });
  let out = '', err = '';
  child.stdout.setEncoding('utf8').on('data', data => { out += data; });
  child.stderr.setEncoding('utf8').on('data', data => { err += data; });
  if (live) child.stdin.write(input + '\n');
  else child.stdin.end(input + '\n');
  const finish = async () => {
    const [code] = await closed;
    assert.ok(![token, hash].some(value => (out + err).includes(value)), 'credential in output');
    return { code, out, err };
  };
  const ready = Promise.race([once(child.stdout, 'data'), closed, delay(15000, null, { ref: false })]).then(() => out);
  return { child, finish, ready };
}

for (const [name, flags, env, input] of [
  ['token argument', [...args, '--token', token], {}, hash],
  ['token environment', args, { STATION_TOKEN: token }, hash],
  ['invalid hash', args, {}, 'invalid'],
  ['wildcard listener', [...args, '--host', '0.0.0.0'], {}, hash],
  ['invalid certificate name', [...args, '--cert-host', 'localhost,DNS:extra'], {}, hash],
  ['missing jobs', [], {}, hash],
  ['invalid marker', ['--marker', '0001'], {}, hash],
] as const) {
  test('rejects ' + name + ' without echoing input', async t => {
    const result = await launch(t, [...flags], env, input).finish();
    assert.equal(result.code, 1);
    assert.equal(result.out, '');
    assert.equal(result.err, 'Invalid station trial input. Supply only the hash on stdin.\n');
  });
}

async function running(t: TestContext, flags = args, live: boolean | 'single' = false) {
  const { child, finish, ready } = launch(t, flags, {}, hash, '', live);
  const line = await ready;
  assert.ok(line.startsWith('{'), 'expected server address and certificate');
  const { url, certificate } = JSON.parse(line);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function command(value: string) {
    child.stdin.write(value + '\n');
    const line = await lines.next();
    assert.ok(!line.done, 'station must answer each tap on a single connection');
    return JSON.parse(line.value);
  }
  const ca = readFileSync(certificate, 'utf8');
  function post(value: string, path = '/trial/claim') {
    return new Promise<{ code: number; body: string }>((resolve, reject) => {
      request(url + path, { ca, method: 'POST', agent: false,
        headers: { authorization: 'Bearer ' + value } }, res => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve({ code: res.statusCode!, body }));
      }).on('error', reject).end();
    });
  }
  return { child, finish, post, url, certificate, command };
}

test('loopback TLS denies a wrong token and starts empty after stdin ends', async t => {
  const { child, finish, post, url, certificate } = await running(t);
  assert.match(url, /^https:\/\/127\.0\.0\.1:\d+$/);
  const local = Object.values(networkInterfaces()).flat().find(ip => ip?.family === 'IPv4' && !ip.internal);
  assert.ok(local);
  const probe = connect(Number(new URL(url).port), local.address);
  await assert.rejects(once(probe, 'connect'), { code: 'ECONNREFUSED' }).finally(() => probe.destroy());
  assert.deepEqual(await post('cd'.repeat(32)), { code: 403, body: '' });
  assert.deepEqual(await post(token), { code: 204, body: '' });
  child.kill('SIGINT');
  assert.deepEqual(await finish(), { code: 0, out: JSON.stringify({ url, certificate }) + '\n', err: '' });
});

test('the explicit DNS name verifies with the printed certificate', async t => {
  const { url, post } = await running(t, [...args, '--host', '127.0.0.1', '--cert-host', 'localhost']);
  assert.match(url, /^https:\/\/localhost:\d+$/);
  assert.equal((await post('cd'.repeat(32))).code, 403);
});

test('SIGTERM and a second signal close TLS, stop PostgreSQL and remove its directory', async t => {
  const { child, finish, post, certificate } = await running(t);
  const root = dirname(certificate);
  const pid = parseInt(readFileSync(root + '/data/postmaster.pid', 'utf8'));
  process.kill(pid, 0);
  child.kill('SIGTERM');
  child.kill('SIGINT');
  assert.equal((await finish()).code, 0);
  await assert.rejects(post(token), { code: 'ECONNREFUSED' });
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal(existsSync(root), false);
});

test('station tap checks the claim with one available connection', async t => {
  const { command, post } = await running(t, args, 'single');
  assert.equal((await command('tap 1')).outcome, 'created');
  assert.equal((await post(token)).code, 200);
  assert.equal((await command('tap 1')).outcome, 'reprint');
});

test('live taps reuse the marker after a claim and jobs distinguishes reports from claims', async t => {
  const { child, finish, post, command } = await running(t, args, true);
  assert.deepEqual(await command('jobs'), { jobs: [] });
  const first = await command('tap 1');
  assert.equal(first.outcome, 'created');
  const label = { markerBits: markers[0], dictionaryVersion: 'trial-6x6' };
  assert.deepEqual(JSON.parse((await post(token)).body), { ...label, jobId: first.jobId });
  const second = await command('tap 1');
  assert.equal(second.outcome, 'reprint');
  assert.notEqual(second.jobId, first.jobId);
  assert.deepEqual(await command('tap 1'), { outcome: 'duplicate' });
  const jobs = [{ jobId: first.jobId, member: 1, claimed: true, reported: false },
    { jobId: second.jobId, member: 1, claimed: false, reported: false }];
  for (const bad of ['tap 0', 'tap 4', 'tap 1 extra', token, hash]) {
    assert.deepEqual(await command(bad), { error: 'Invalid command' });
  }
  assert.deepEqual(await command('jobs'), { jobs });
  assert.deepEqual(JSON.parse((await post(token)).body), { ...label, jobId: second.jobId });
  assert.equal((await post(token, '/trial/attempt/' + second.jobId)).code, 204);
  assert.deepEqual(await command('jobs'), { jobs: [jobs[0], { ...jobs[1], claimed: true, reported: true }] });
  child.stdin.end();
  assert.equal((await post(token)).code, 204);
  child.kill();
  assert.equal((await finish()).code, 0);
});

test('refuses rotated copies of a marker before listening', async t => {
  const { ready, finish } = launch(t, [...args, '--marker', markers[0].split('').reverse().join('')]);
  assert.equal(await ready, '');
  assert.equal((await finish()).code, 1);
});

async function queued(t: TestContext) {
  const { post, command, certificate } = await running(t, args, true);
  const jobs: string[] = [];
  for (const i of markers.keys()) jobs.push((await command('tap ' + (i + 1))).jobId);
  assert.deepEqual(await command('jobs'), {
    jobs: jobs.map((jobId, i) => ({ jobId, member: i + 1, claimed: false, reported: false })),
  });
  return { post, certificate, jobs };
}

test('the registered token claims each job in order with and without a report', async t => {
  const { post, jobs } = await queued(t);
  for (const [index, markerBits] of markers.entries()) {
    const job = await post(token);
    assert.equal(job.code, 200);
    assert.deepEqual(JSON.parse(job.body), { jobId: jobs[index], markerBits, dictionaryVersion: 'trial-6x6' });
    if (index === 0) assert.deepEqual(await post(token, '/trial/attempt/' + jobs[0]), { code: 204, body: '' });
  }
  assert.deepEqual(await post(token), { code: 204, body: '' });
});

test('the printed order matches every queued job and ledger marker', async t => {
  const { jobs, certificate } = await queued(t);
  assert.equal(jobs.length, markers.length);
  const db = new pg.Pool({ host: dirname(certificate), port: 5432, user: 'fixture', database: 'postgres' });

  const { rows } = await db.query(`SELECT j.id, i.marker_bits FROM station_trial.queue q
    JOIN print_jobs j ON q.job_id = j.id JOIN sticker_issuances i ON i.id = j.issuance_id ORDER BY q.position`).finally(() => db.end());
  assert.deepEqual(rows, markers.map((marker_bits, index) => ({ id: jobs[index], marker_bits })));
});

for (const [name, sql] of [
  ['unregistered printer', 'UPDATE station_trial.printers SET printer_id=uuidv7()'],
  ['wrong ledger gym', 'UPDATE station_trial.gyms SET ledger_id=ledger_id+1'],
  ['missing mapping', 'DELETE FROM station_trial.gyms'],
  ['ambiguous mapping', 'INSERT INTO station_trial.gyms SELECT uuidv7(), ledger_id FROM station_trial.gyms'],
]) {
  test('refuses to listen with ' + name, async t => {
    const { ready, finish } = launch(t, args, {}, hash, sql);
    assert.equal(await ready, '');
    assert.deepEqual(await finish(), { code: 1, out: '', err: 'Station trial failed.\n' });
  });
}

test('losing the parent during migration still removes PostgreSQL', async t => {
  const dir = mkdtempSync('/tmp/station-test.');
  t.after(() => rmSync(dir, { recursive: true }));
  const node = dir + '/node';
  writeFileSync(node, `#!/bin/sh
echo "$CHALKCUT_TEST_SOCKET" > "$0.tmp" && mv "$0.tmp" "$0.root"
exec "${process.execPath}" "$@"`, { mode: 0o700 });
  const { child, finish } = launch(t, args, { PATH: dir + ':' + process.env.PATH });
  for (let i = 0; !existsSync(node + '.root') && i < 1500; i++) await delay(20);
  const root = readFileSync(node + '.root', 'utf8').trim();
  assert.match(root, /^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/);
  child.kill('SIGKILL');
  await finish();
  for (let i = 0; existsSync(root) && i < 1000; i++) await delay(20);
  assert.equal(existsSync(root), false, root);
});
