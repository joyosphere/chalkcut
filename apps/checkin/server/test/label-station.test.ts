import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { json, text } from 'node:stream/consumers';
import { test, type TestContext } from 'node:test';
import { labelProgress } from '../src/label-progress.js';
import { startLabelStation } from '../src/label-station.js';
import { renderStickerZpl } from '../src/render-sticker-zpl.js';

const host = '127.0.0.1:17846', origin = `http://${host}`;
const gym = JSON.stringify({ gym: 'theclimb-seongsu' });
async function call(path: string, nonce = '', body = gym, headers = {}, method = nonce ? 'POST' : 'GET') {
  const req = request(origin + path, { method, agent: false, headers: { host, origin,
    referer: `${origin}/`, 'content-type': 'application/json', 'x-intent': nonce, ...headers } });
  req.setHeader('content-length', method === 'GET' ? 0 : Buffer.byteLength(body));
  req.end(method === 'GET' ? undefined : body);
  const [res] = await once(req, 'response');
  return { code: res.statusCode, body: await text(res), headers: res.headers };
}

async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'labels-')), directory = join(root, 'station');
  const token = randomBytes(32).toString('hex'), queue = 'PrivatePrinter';
  const label = renderStickerZpl({ markerId: 1, qrCode: randomBytes(16).toString('hex') });
  const file = join(directory, 'progress'), ids: string[] = [], jobs: string[] = [];
  const fake = { issue: (res: ServerResponse) => { res.writeHead(200, { 'Content-Type': 'text/plain' }).end(label); },
    run: () => { jobs.push('lp'); return { status: 0 }; } };
  const issuer = createServer(async (req, res) => {
    ids.push((await json(req) as { requestId: string }).requestId);
    fake.issue(res);
  }).listen(0, '127.0.0.1');
  t.after(() => { issuer.close(); rmSync(root, { recursive: true }); });
  await once(issuer, 'listening');
  const address = issuer.address();
  assert.ok(address && typeof address !== 'string');
  const device = { token, queue, modelConfirmed: true, confirmedStock: '100x60mm@8dots/mm' };
  const loopback = { directory, port: address.port, run: () => fake.run() };
  labelProgress(directory, () => true, device, loopback).initialize(true);
  const start = () => startLabelStation(device, '<main>Station</main>', loopback);
  let server = await start();
  t.after(() => { server.close(); });
  const restart = async () => { server.close(); server = await start(); };
  return { start, server, ids, jobs, fake, restart, file, read: () => readFileSync(file, 'utf8') };
}

test('L5b-1: one fixed loopback listener', async t => {
  const f = await setup(t);
  assert.deepEqual(f.server.address(), { address: '127.0.0.1', family: 'IPv4', port: 17846 });
  await assert.rejects(f.start(), { code: 'EADDRINUSE' });
});

const status = async () => JSON.parse((await call('/status')).body);
test('L5b-1: page and status never print or permit framing or caching', async t => {
  const f = await setup(t), page = await call('/'), view = await call('/status');
  assert.equal(page.body, '<main>Station</main>');
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  for (const res of [page, view]) assert.equal(res.headers['cache-control'], 'no-store');
  const { nonce } = JSON.parse(view.body);
  assert.match(nonce, /^[0-9a-f-]{36}$/);
  assert.deepEqual(JSON.parse(view.body), { action: 'print', nonce });
  assert.deepEqual([f.ids, f.jobs], [[], []]);
});

test('L5b-1: one issue and one handoff expose only the outcome', async t => {
  const logs = (['log', 'error', 'warn', 'info'] as const).map(key => t.mock.method(console, key, () => {}));
  const f = await setup(t), result = await call('/print', (await status()).nonce);
  assert.deepEqual([result.code, result.body, f.ids.length, f.jobs], [200, 'queued', 1, ['lp']]);
  assert.equal(result.headers['cache-control'], 'no-store');
  for (const log of logs) assert.equal(log.mock.callCount(), 0);
});

test('L5b-1: reject remote client, wrong host, origin, page, method, payload or type', async t => {
  const f = await setup(t), nonce = (await status()).nonce;
  f.server.once('connection', socket => Object.defineProperty(socket, 'remoteAddress', { value: '192.0.2.1' }));
  const codes = [];
  for (const headers of [{}, { host: 'other' }, { origin: 'null' }, { origin: '' }, { referer: `${origin}/other` },
    { 'content-encoding': 'gzip' }, { 'content-type': 'text/plain' }, { 'content-type': ['application/json', 'text/plain'] }]) {
    codes.push((await call('/print', nonce, gym, headers)).code);
  }
  for (const body of ['{}', '{', gym.replace('}', ',"queue":"other"}'), 'x'.repeat(1024)]) {
    codes.push((await call('/print', nonce, body)).code);
  }
  for (const method of ['GET', 'PUT', 'OPTIONS']) codes.push((await call('/print', nonce, gym, {}, method)).code);
  assert.deepEqual(codes, Array(15).fill(403));
  assert.deepEqual([f.ids, f.jobs], [[], []]);
});

test('L5b-1: refresh, another tab or missing intent invalidates a click', async t => {
  const f = await setup(t), old = await status(), next = await status();
  assert.equal((await call('/print', old.nonce)).code, 409);
  await call('/');
  assert.equal((await call('/print', next.nonce)).code, 409);
  assert.equal((await call('/print', '', gym, {}, 'POST')).code, 409);
  assert.deepEqual(f.ids, []);
});

test('L5b-1: concurrent clicks and replay issue only once', async t => {
  const f = await setup(t), { nonce } = await status(), click = () => call('/print', nonce);
  assert.deepEqual((await Promise.all([click(), click()])).map(r => r.code).sort(), [200, 409]);
  assert.equal((await click()).code, 409);
  assert.deepEqual([f.ids.length, f.jobs], [1, ['lp']]);
});

async function heldIssue(t: TestContext) {
  const f = await setup(t), waiting = Promise.withResolvers<ServerResponse>(), issue = f.fake.issue;
  f.fake.issue = waiting.resolve;
  const first = call('/print', (await status()).nonce);
  const res = await Promise.race([waiting.promise, first]);
  if ('code' in res) assert.fail(`Request ended before issuance: ${res.code}`);
  return { f, issue, first, res };
}
test('L5b-1: another tab cannot start a job during issuance', async t => {
  const { first, res } = await heldIssue(t), view = await call('/status');
  res.destroy();
  await first;
  assert.equal(view.code, 409);
});

for (const [reason, failure] of [['lost', 'unavailable'], ['malformed', 'invalid_response']]) {
  test(`L5b-2: ${reason} response retries the persisted UUID only after a new click`, async t => {
    const f = await setup(t), issue = f.fake.issue;
    let saved = '';
    f.fake.issue = res => { saved = f.read(); if (reason === 'lost') res.destroy(); else res.end('broken'); };
    assert.equal((await call('/print', (await status()).nonce)).body, failure);
    assert.deepEqual(f.jobs, []);
    await f.restart();
    const { action, nonce } = await status();
    assert.equal(action, 'retry');
    assert.equal((await call('/print', nonce)).code, 409);
    f.fake.issue = issue;
    assert.equal((await call('/retry', (await status()).nonce)).body, 'queued');
    assert.match(saved, new RegExp(`^${f.ids[0]}:[a-f0-9]{64}$`));
    assert.deepEqual(f.ids, [f.ids[0], f.ids[0]]);
    assert.deepEqual(f.jobs, ['lp']);
  });
}

test('L5b-2: definitive refusal discards the UUID', async t => {
  const f = await setup(t);
  f.fake.issue = res => res.writeHead(401).end();
  assert.equal((await call('/print', (await status()).nonce)).body, 'unauthorized');
  assert.equal((await status()).action, 'print');
  assert.equal(f.read(), 'ready');
});

for (const sent of [false, true]) {
  test(`L5b-2: interruption ${sent ? 'after' : 'before'} delivery persists a check, not a retry`, async t => {
    const f = await setup(t), run = f.fake.run;
    let atHandoff = '';
    f.fake.run = () => {
      atHandoff = f.read();
      if (sent) run();
      throw Error('lost queue result');
    };
    const old = (await status()).nonce;
    assert.equal((await call('/print', old)).body, 'uncertain');
    assert.equal(atHandoff, 'check');
    await f.restart();
    const { action, nonce } = await status();
    assert.equal(action, 'confirm');
    for (const path of ['/print', '/retry']) assert.equal((await call(path, nonce)).code, 409);
    assert.equal((await call('/confirm', nonce, '{"checked":false}')).code, 403);
    assert.equal((await call('/confirm', nonce, '{"checked":true}')).body, 'ready');
    assert.deepEqual([f.ids.length, f.jobs.length], [1, Number(sent)]);
    assert.equal((await call('/print', old)).code, 409);
    f.fake.run = run;
    assert.equal((await call('/print', (await status()).nonce)).body, 'queued');
    assert.notEqual(f.ids[0], f.ids[1]);
    assert.equal((await status()).action, 'confirm');
  });
}

for (const failure of ['missing', 'corrupt', 'directory', 'write', 'before send', 'damaged during issue']) {
  test(`L5b-2: fail closed on progress ${failure}`, async t => {
    const f = await setup(t), { nonce } = await status(), issue = f.fake.issue;
    const block = () => mkdirSync(`${f.file}.next`, { recursive: true });
    if (failure === 'missing') rmSync(f.file);
    if (failure === 'corrupt') writeFileSync(f.file, 'bad');
    if (failure === 'directory') rmSync(dirname(f.file), { recursive: true });
    if (failure === 'damaged during issue') f.fake.issue = res => { writeFileSync(f.file, 'bad'); issue(res); };
    if (failure === 'write') block();
    if (failure === 'before send') f.fake.issue = res => { block(); issue(res); };
    assert.equal((await call('/print', nonce)).code, 503);
    assert.deepEqual([f.ids.length, f.jobs], [['before send', 'damaged during issue'].includes(failure) ? 1 : 0, []]);
    if (failure === 'missing' || failure === 'corrupt') {
      await f.restart();
      assert.equal((await call('/status')).code, 503);
    }
  });
}

test('L5b-2: an old listener cannot deliver after releasing the port', async t => {
  const { f, issue, first, res } = await heldIssue(t);
  await f.restart();
  issue(res);
  assert.equal((await first).code, 503);
  assert.deepEqual(f.jobs, []);
});

test('L5b-1: foreign and subresource requests cannot invalidate the station tab', async t => {
  const f = await setup(t), referer = 'http://127.0.0.1:17847/';
  const open = async (headers: Record<string, string>) => {
    const req = request(origin, { headers, agent: false });
    req.end();
    const [res] = await once(req, 'response');
    res.resume();
    return res.statusCode;
  };
  const doc = { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' };
  assert.equal(await open({ ...doc, 'sec-fetch-site': 'none' }), 200);
  assert.equal(await open({ ...doc, 'sec-fetch-site': 'same-origin', referer: `${origin}/` }), 200);
  const { nonce } = await status();
  const codes = [await open({ referer, 'sec-fetch-dest': 'image' }), await open({ referer }),
    await open({ 'sec-fetch-dest': 'image' }), await open({ 'sec-fetch-mode': 'no-cors' }),
    await open({ ...doc, 'sec-fetch-site': 'same-site' }), await open({ ...doc, 'sec-fetch-site': 'cross-site' })];
  const result = await call('/print', nonce);
  assert.deepEqual([codes, result.code, f.ids.length, f.jobs], [Array(6).fill(403), 200, 1, ['lp']]);
});

test('L5b-1: aborting an old upload preserves the new tab intent', async t => {
  const f = await setup(t), old = await status(), opened = once(f.server, 'request');
  const req = request(`${origin}/print`, { method: 'POST', agent: false, headers: { origin, referer: `${origin}/`,
    'content-type': 'application/json', 'content-length': gym.length, 'x-intent': old.nonce } });
  req.write(gym[0]);
  const [, res] = await opened, closed = once(res, 'close'), aborted = once(req, 'error');
  await call('/');
  const { nonce } = await status();
  req.destroy();
  await Promise.all([closed, aborted]);
  const result = await call('/print', nonce), replay = await call('/print', nonce);
  assert.deepEqual([result.code, result.body, replay.code, f.ids.length, f.jobs], [200, 'queued', 409, 1, ['lp']]);
});
