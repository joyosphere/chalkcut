import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { test, type TestContext } from 'node:test';
import { labelProgress } from '../src/label-progress.js';
import { renderStickerZpl } from '../src/render-sticker-zpl.js';

async function setup(t: TestContext, install = true) {
  const root = mkdtempSync(join(tmpdir(), 'labels-')), directory = join(root, 'station');
  const file = join(directory, 'progress'), ids: string[] = [], jobs: string[] = [];
  const device = { token: randomBytes(32).toString('hex'), queue: 'Fake', modelConfirmed: true, confirmedStock: '100x60mm@8dots/mm' };
  const label = renderStickerZpl({ markerId: 1, qrCode: randomBytes(16).toString('hex') });
  const issue = (res: ServerResponse) => { res.writeHead(200, { 'Content-Type': 'text/plain' }).end(label); };
  const run = () => { jobs.push('lp'); return { status: 0 }; };
  const fake = { issue, run, active: true };
  const issuer = createServer(async (req, res) => {
    ids.push((await json(req) as { requestId: string }).requestId);
    fake.issue(res);
  }).listen(0, '127.0.0.1');
  t.after(() => { issuer.close(); rmSync(root, { recursive: true }); });
  await once(issuer, 'listening');
  const address = issuer.address();
  assert.ok(address && typeof address !== 'string');
  const loopback = { port: address.port, run: () => fake.run() };
  const open = () => labelProgress(directory, () => fake.active, device, loopback);
  const initial = open();
  if (install) initial.initialize(true);
  return { initial, open, fake, device, ids, jobs, issue, run, directory, file, read: () => readFileSync(file, 'utf8') };
}

test('L5b-2: opening an absent station never installs it', async t => {
  const f = await setup(t, false);
  assert.throws(f.initial.action);
  await assert.rejects(f.open().perform('print'));
  assert.equal(existsSync(f.directory), false);
  assert.deepEqual(f.ids, []);
});

test('L5b-2: only explicit checked installation creates a new record once', async t => {
  const f = await setup(t, false);
  f.fake.active = false;
  assert.throws(() => f.initial.initialize(true));
  f.fake.active = true;
  assert.throws(() => f.initial.initialize(false));
  assert.equal(existsSync(f.directory), false);
  f.initial.initialize(true);
  assert.equal(f.read(), 'ready');
  assert.equal(await f.initial.perform('print'), 'queued');
  assert.throws(() => f.open().initialize(true));
  assert.equal(f.read(), 'check');
  rmSync(f.file);
  assert.throws(() => f.open().initialize(true));
  assert.equal(existsSync(f.file), false);
});

test('L5b-2: losing the directory after uncertain delivery stops even after restart', async t => {
  const f = await setup(t);
  f.fake.run = () => { f.run(); throw Error(); };
  assert.equal(await f.initial.perform('print'), 'uncertain');
  rmSync(f.directory, { recursive: true });
  assert.throws(f.initial.action);
  assert.throws(f.open().action);
  await assert.rejects(f.open().perform('print'));
  assert.deepEqual([f.ids.length, f.jobs], [1, ['lp']]);
});

for (const [reason, failure] of [['lost', 'unavailable'], ['malformed', 'invalid_response']]) {
  test(`L5b-2: ${reason} response retries the persisted UUID only after a new click`, async t => {
    const f = await setup(t);
    let saved = '';
    f.fake.issue = res => { saved = f.read(); if (reason === 'lost') res.destroy(); else res.end('broken'); };
    assert.equal(await f.initial.perform('print'), failure);
    assert.deepEqual(f.jobs, []);
    const next = f.open();
    assert.equal(next.action(), 'retry');
    await assert.rejects(next.perform('print'));
    f.fake.issue = f.issue;
    assert.equal(await next.perform('retry'), 'queued');
    assert.match(saved, new RegExp(`^${f.ids[0]}:[a-f0-9]{64}$`));
    assert.deepEqual(f.ids, [f.ids[0], f.ids[0]]);
    assert.deepEqual(f.jobs, ['lp']);
  });
}

const refused = [[400, 'rejected'], [401, 'unauthorized'], [404, 'rejected'], [409, 'conflict'], [422, 'exhausted']] as const;
for (const [status, result] of refused) {
  test(`L5b-2: first refusal ${status} discards the UUID`, async t => {
    const f = await setup(t);
    f.fake.issue = res => { res.writeHead(status).end(); };
    const outcome = await f.initial.perform('print');
    assert.equal(f.open().action(), 'print');
    assert.equal(outcome, result);
    assert.equal(f.read(), 'ready');
    f.fake.issue = f.issue;
    assert.equal(await f.open().perform('print'), 'queued');
    assert.notEqual(f.ids[0], f.ids[1]);
    assert.deepEqual(f.jobs, ['lp']);
  });
}

for (const [status, result] of [...refused, [0, 'not_ready'] as const]) {
  test(`L5b-2: recovery after ${status || result} distinguishes lookup from refusal before lookup`, async t => {
    const f = await setup(t);
    f.fake.issue = res => res.destroy();
    assert.equal(await f.initial.perform('print'), 'unavailable');
    f.device.modelConfirmed = status !== 0;
    f.fake.issue = res => { res.writeHead(status).end(); };
    const outcome = await f.open().perform('retry');
    const action = status === 409 || status === 422 ? 'print' : 'retry';
    assert.equal(f.open().action(), action);
    assert.equal(outcome, result);
    f.device.modelConfirmed = true;
    f.fake.issue = f.issue;
    assert.equal(await f.open().perform(action), 'queued');
    assert.equal(new Set(f.ids).size, action === 'retry' ? 1 : 2);
    assert.deepEqual(f.jobs, ['lp']);
  });
}

for (const sent of [false, true]) {
  test(`L5b-2: interruption ${sent ? 'after' : 'before'} delivery persists a check, not a retry`, async t => {
    const f = await setup(t);
    let atHandoff = '';
    f.fake.run = () => { atHandoff = f.read(); if (sent) f.run(); throw Error('lost queue result'); };
    assert.equal(await f.initial.perform('print'), 'uncertain');
    assert.equal(atHandoff, 'check');
    const next = f.open();
    assert.equal(next.action(), 'confirm');
    for (const action of ['print', 'retry']) await assert.rejects(next.perform(action));
    assert.equal(await next.perform('confirm'), 'ready');
    assert.deepEqual([f.ids.length, f.jobs.length], [1, Number(sent)]);
    f.fake.run = f.run;
    assert.equal(await next.perform('print'), 'queued');
    assert.notEqual(f.ids[0], f.ids[1]);
    assert.equal(f.open().action(), 'confirm');
  });
}

test('L5b-2: even a checksummed pending record needs a valid request UUID', async t => {
  const f = await setup(t);
  assert.equal(f.initial.action(), 'print');
  const invalid = 'x'.repeat(36);
  writeFileSync(f.file, `${invalid}:${createHash('sha256').update(invalid).digest('hex')}`);
  assert.throws(f.open().action);
  await assert.rejects(f.open().perform('retry'));
  assert.deepEqual(f.ids, []);
});

for (const failure of ['missing', 'corrupt', 'hash mismatch', 'write', 'before send', 'damaged during issue', 'inactive']) {
  test(`L5b-2: fail closed on progress ${failure}`, async t => {
    const f = await setup(t);
    assert.equal(f.initial.action(), 'print');
    const block = () => mkdirSync(`${f.file}.next`);
    if (failure === 'missing') rmSync(f.file);
    if (failure === 'corrupt') writeFileSync(f.file, 'bad');
    if (failure === 'hash mismatch') writeFileSync(f.file, `${randomUUID()}:${'0'.repeat(64)}`);
    if (failure === 'write') block();
    if (failure === 'before send') f.fake.issue = res => { block(); f.issue(res); };
    if (failure === 'damaged during issue') f.fake.issue = res => { writeFileSync(f.file, 'bad'); f.issue(res); };
    if (failure === 'inactive') f.fake.issue = res => { f.fake.active = false; f.issue(res); };
    if (['missing', 'corrupt', 'hash mismatch', 'write'].includes(failure)) {
      await assert.rejects(f.initial.perform('print'));
      await assert.rejects(f.open().perform('retry'));
      assert.deepEqual(f.ids, []);
      if (failure !== 'write') assert.throws(f.open().action);
    } else {
      assert.equal(await f.initial.perform('print'), 'storage_failed');
      assert.equal(f.ids.length, 1);
    }
    assert.deepEqual(f.jobs, []);
  });
}

for (const [status] of refused) {
  for (const damage of ['missing', 'corrupt', 'changed']) {
    test(`L5b-2: refusal ${status} never overwrites a ${damage} record`, async t => {
      const f = await setup(t);
      const replacement = damage === 'changed' ? 'check' : 'bad';
      f.fake.issue = res => {
        if (damage === 'missing') rmSync(f.file);
        else writeFileSync(f.file, replacement);
        res.writeHead(status).end();
      };
      await assert.rejects(f.initial.perform('print'));
      if (damage === 'missing') assert.equal(existsSync(f.file), false);
      else assert.equal(f.read(), replacement);
      if (damage === 'changed') assert.equal(f.open().action(), 'confirm');
      else assert.throws(f.open().action);
      assert.deepEqual(f.jobs, []);
    });
  }
}

for (const status of [401, 409, 422]) for (const kind of ['truncated', 'nonempty']) {
  test(`L5b-2: ${kind} ${status} preserves the unanswered UUID`, async t => {
    const f = await setup(t);
    f.fake.issue = res => res.destroy();
    if (status !== 401) assert.equal(await f.initial.perform('print'), 'unavailable');
    f.fake.issue = res => {
      res.writeHead(status, { 'Transfer-Encoding': 'chunked' });
      if (kind === 'nonempty') res.end('unexpected');
      else { res.flushHeaders(); res.socket?.end(); }
    };
    await f.open().perform(status === 401 ? 'print' : 'retry');
    assert.equal(f.open().action(), 'retry');
    f.fake.issue = f.issue;
    assert.equal(await f.open().perform('retry'), 'queued');
    assert.equal(new Set(f.ids).size, 1);
    assert.deepEqual(f.jobs, ['lp']);
  });
}
