import assert from 'node:assert/strict';
import type { SpawnSyncOptions } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import https from 'node:https';
import { text } from 'node:stream/consumers';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { queueSticker } from '../src/queue-sticker.js';
import { renderStickerZpl } from '../src/render-sticker-zpl.js';

const station = () => ({ token: randomBytes(32).toString('base64url'), queue: 'Zebra_1-USB',
  modelConfirmed: true, confirmedStock: '100x60mm@8dots/mm' });
const request = () => ({ gym: 'theclimb-seongsu', requestId: String(randomUUID()) });
const label = (markerId = 0) => renderStickerZpl({ markerId, qrCode: randomBytes(16).toString('hex') });

async function fixture(t: TestContext, respond: (res: ServerResponse) => void) {
  const device = station(), job = request(), events: string[] = [];
  const calls: { file: string; args: string[]; options: SpawnSyncOptions }[] = [];
  const server = createServer(async (req, res) => {
    const body = await text(req);
    const authorized = req.headersDistinct.authorization?.length === 1 &&
      req.headers.authorization === `Bearer ${device.token}` && !req.headers.cookie;
    const exact = req.headers['content-type'] === 'application/json' && body === JSON.stringify({ gym: job.gym, requestId: job.requestId });
    events.push(authorized && exact ? `${req.method} ${req.url}` : 'wrong credential or payload');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    respond(res);
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const loopback = { port: address.port, run(file: string, args: string[], options: SpawnSyncOptions): { status: number | null; error?: Error } {
    events.push('lp');
    calls.push({ file, args, options });
    return { status: 0 };
  } };
  const save = async () => { await Promise.resolve(); events.push('saved'); return true; };
  return { device, job, events, calls, loopback, submit: () => queueSticker(device, job, save, loopback) };
}

const issued = 'POST /api/device/sticker-labels';

test('L5a-1: fixed production HTTPS endpoint never returns credential errors verbatim', async t => {
  const device = station();
  let target = '';
  const fail = (url: string) => { target = String(url); throw Error(device.token); };
  t.mock.method(globalThis, 'fetch', fail);
  t.mock.method(https, 'request', fail);
  const result = await queueSticker(device, request(), async () => false);
  assert.equal(target, 'https://chalkcut.ddev.kim/api/device/sticker-labels');
  assert.equal(result, 'unavailable');
});

test('L5a-1: one authenticated gym and UUID request precedes save and queue', async t => {
  const f = await fixture(t, res => res.end(label()));
  Object.assign(f.job, { ignored: 'never on the wire' });
  const result = await f.submit();
  assert.deepEqual(f.events, [issued, 'saved', 'lp']);
  assert.equal(result, 'queued');
});

for (const [reason, change] of Object.entries({
  gym: { gym: 'other' }, uuid: { requestId: 'invalid' }, credential: { token: '' },
  missingToken: { token: undefined }, unsafeToken: { token: 'a,b' }, missingQueue: { queue: undefined },
  model: { modelConfirmed: undefined }, paper: { confirmedStock: undefined }, density: { confirmedStock: '100x60mm@12dots/mm' },
  unconfirmed: { modelConfirmed: 'true' }, queue: { queue: '' }, option: { queue: '-h' }, remote: { queue: 'z@host' }, shell: { queue: 'lp;echo' },
})) {
  test(`L5a-1: no issuance without safe settings: ${reason}`, async t => {
    const f = await fixture(t, res => res.end(label()));
    Object.assign(reason === 'gym' || reason === 'uuid' ? f.job : f.device, change);
    const result = await f.submit();
    assert.deepEqual(f.events, []);
    assert.equal(result, 'not_ready');
  });
}

test('L5a-1: test destination accepts a loopback port only', async t => {
  const f = await fixture(t, res => res.end(label()));
  Object.assign(f.loopback, { port: `80@127.0.0.1:${f.loopback.port}` });
  const result = await f.submit();
  assert.deepEqual(f.events, []);
  assert.equal(result, 'not_ready');
});

for (const [status, outcome] of [[401, 'unauthorized'], [404, 'invalid_response'], [409, 'conflict'],
  [422, 'exhausted'], [500, 'unavailable'], [201, 'invalid_response'], [307, 'invalid_response']] as const) {
  test(`L5a-1: no output or redirect on ${status}`, async t => {
    const f = await fixture(t, res => res.writeHead(status, { Location: '/elsewhere' }).end(label()));
    const result = await f.submit();
    assert.deepEqual(f.events, [issued]);
    assert.equal(result, outcome);
  });
}

for (const status of [400, 404]) {
  test(`L5b-2: empty ${status} is a definitive refusal`, async t => {
    const f = await fixture(t, res => res.writeHead(status).end());
    assert.equal(await f.submit(), 'rejected');
    assert.deepEqual(f.events, [issued]);
  });
}

for (const [reason, chunk] of [['slow body', '^XA'], ['oversize', 'X'.repeat(32769)]]) {
  test(`L5a-1: abort unfinished ${reason}`, { timeout: 8000 }, async t => {
    const f = await fixture(t, res => res.write(chunk));
    const result = await f.submit();
    assert.deepEqual(f.events, [issued]);
    assert.equal(result, reason === 'oversize' ? 'invalid_response' : 'unavailable');
  });
}

test('L5a-2: all 50 labels reach local lp once as original raw stdin only', async t => {
  let zpl = '';
  const f = await fixture(t, res => {
    res.setHeader('Content-Type', 'text/plain');
    res.write(zpl.slice(0, 42));
    res.end(zpl.slice(42));
  });
  for (let marker = 0; marker < 50; marker++) {
    zpl = label(marker);
    f.job.requestId = randomUUID();
    f.device.queue = `Queue_${marker}`;
    const result = await f.submit();
    assert.equal(f.calls.length, marker + 1);
    const { file, args, options: { input, ...options } } = f.calls[marker];
    assert.equal(file, '/usr/bin/lp');
    assert.deepEqual(args, ['-h', 'localhost', '-d', f.device.queue, '-n', '1', '-o', 'raw', '-']);
    assert.deepEqual(options, { env: {}, shell: false, timeout: 5000, killSignal: 'SIGKILL', stdio: ['pipe', 'ignore', 'ignore'] });
    assert.ok(Buffer.isBuffer(input) && input.equals(Buffer.from(zpl)));
    assert.equal(result, 'queued');
  }
});

for (const [reason, body] of Object.entries({
  multiple: label() + label(), command: label().replace('^XZ', '^PQ2^XZ'), bitmap: label().replace('FFFF', 'FF0F'),
  control: label().replace('^XA', '~JA'), qr: label().replace(/\^FDMA,./, '^FDMA,G'),
  prefix: `\uFEFF${label()}`, suffix: `${label()}\n`, truncated: label().slice(0, -1), mime: label(),
})) {
  test(`L5a-2: reject before save: ${reason}`, async t => {
    const f = await fixture(t, res => {
      if (reason === 'mime') res.setHeader('Content-Type', 'text/plainx');
      res.end(body);
    });
    const result = await f.submit();
    assert.deepEqual(f.events, [issued]);
    assert.equal(result, 'invalid_response');
  });
}

for (const failure of ['false', 'rejection']) {
  test(`L5a-2: no delivery after save ${failure}`, async t => {
    const f = await fixture(t, res => res.end(label()));
    const result = await queueSticker(f.device, f.job, async () => {
      f.events.push('saving');
      if (failure === 'rejection') throw Error(f.device.token);
      return false;
    }, f.loopback);
    assert.deepEqual(f.events, [issued, 'saving']);
    assert.equal(result, 'storage_failed');
  });
}

for (const failure of ['nonzero', 'timeout', 'error', 'throw']) {
  test(`L5a-2: no retry or disclosure on queue ${failure}`, async t => {
    const zpl = label(), f = await fixture(t, res => res.end(zpl));
    const logs = (['error', 'warn', 'log', 'info'] as const).map(key => t.mock.method(console, key, () => {}));
    const cause = Error(f.device.token + zpl);
    const run = f.loopback.run;
    f.loopback.run = (...args) => {
      run(...args);
      if (failure === 'throw') throw cause;
      if (failure === 'timeout') return { status: null, error: Object.assign(cause, { code: 'ETIMEDOUT' }) };
      return failure === 'error' ? { status: 0, error: cause } : { status: 1 };
    };
    const result = await f.submit();
    assert.deepEqual(f.events, [issued, 'saved', 'lp']);
    assert.equal(result, 'uncertain');
    for (const log of logs) assert.equal(log.mock.callCount(), 0);
  });
}

test('L5a-2: request unencoded bytes without accepting automatic decompression', async t => {
  let encoding: string | undefined;
  const f = await fixture(t, res => {
    encoding = res.req.headers['accept-encoding'];
    res.setHeader('Content-Encoding', 'gzip');
    res.end(gzipSync(label()));
  });
  const result = await f.submit();
  assert.deepEqual(f.events, [issued]);
  assert.equal(encoding, 'identity');
  assert.equal(result, 'invalid_response');
});

test('L5a-1: never retry a 421 even when the next POST would issue a label', async t => {
  let first = true;
  const f = await fixture(t, res => {
    if (first) { first = false; res.writeHead(421).end(); }
    else res.end(label());
  });
  const result = await f.submit();
  assert.deepEqual(f.events, [issued]);
  assert.equal(result, 'invalid_response');
});

test('L5a-1: fail within the deadline on a 101 upgrade without retry or output', async t => {
  const f = await fixture(t, res => res.writeHead(101, { Connection: 'Upgrade', Upgrade: 'websocket' }).end());
  const result = await Promise.race([f.submit(), delay(5000, 'deadline', { ref: false })]);
  assert.deepEqual(f.events, [issued]);
  assert.equal(result, 'unavailable');
});
