import assert from 'node:assert/strict';
import { once } from 'node:events';
import { get, type ServerResponse } from 'node:http';
import { PassThrough, Readable, Transform } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { test } from 'node:test';
import { serveMedia } from './support/clip-media.js';

const bytes = Buffer.from('0123456789');
const key = 'private/synthetic-object';
async function request(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  const { headers } = response;
  assert.deepEqual([
    headers.get('cache-control'), headers.get('x-content-type-options'),
    headers.get('cross-origin-resource-policy'), headers.get('access-control-allow-origin'),
  ], ['no-store', 'nosniff', 'same-origin', null]);
  assert.ok(![...headers.values()].join().includes(key));
  return response;
}

function expectMedia(name: string, method: string, range: string | undefined, size: number, status: number,
  span?: [number, number], body = '') {
  test(`E5a-1: ${name}`, async t => {
    const read = t.mock.fn((a: number, b: number) => Readable.from(bytes.subarray(a, b + 1)));
    const url = await serveMedia(t, { size, read });
    const response = await request(url, { method, headers: range === undefined ? {} : { range } });
    const part = span && range ? `bytes ${span.join('-')}/${size}` : null;
    assert.deepEqual(read.mock.calls.map(call => call.arguments), span ? [span] : []);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.equal(response.headers.get('content-range'), status === 416 ? `bytes */${size}` : part);
    assert.equal(response.headers.get('content-length'), String(method === 'HEAD' ? size : body.length));
    assert.equal(await response.text(), body);
  });
}
for (const [range, start, end, body] of [
  [undefined, 0, 9, '0123456789'], ['bytes=0-0', 0, 0, '0'], ['bytes=9-9', 9, 9, '9'],
  ['bytes=6-', 6, 9, '6789'], ['bytes=7-30', 7, 9, '789'], ['BYTES=02-04', 2, 4, '234'],
  ['bytes=-2', 8, 9, '89'], ['bytes=-20', 0, 9, '0123456789'],
] as const) expectMedia(`GET ${range ?? 'full'} reads only the inclusive interval`,
  'GET', range, 10, range ? 206 : 200, [start, end], body);
for (const range of [
  '', 'items=0-1', 'bytes=-', 'bytes=-0', 'bytes=1.5-3', 'bytes=1-2x', 'bytes=4-2', 'bytes=10-',
  'bytes=0-1,4-5', 'bytes=9007199254740992-', 'bytes=1-9007199254740992', 'bytes=-9007199254740992',
]) expectMedia(`reject "${range}" without reading`, 'GET', range, 10, 416);
for (const range of [undefined, 'bytes=0-0', 'bytes=20-'])
  expectMedia(`HEAD ${range ?? 'full'} reports full size without reading`, 'HEAD', range, 10, 200);
for (const [size, range, status] of [[0, undefined, 200], [0, 'bytes=-1', 416], [2 ** 53, undefined, 500]] as const)
  expectMedia(`size ${size} and ${range ?? 'full'} require no read`, 'GET', range, size, status);

for (const [use, type, disposition] of [
  ['thumbnail', 'image/jpeg', null], ['playback', 'video/mp4', null],
  ['download', 'video/mp4', 'attachment; filename="clip.mp4"'],
] as const) {
  test(`E5a-2: ${use} sets only its own media headers`, async t => {
    const url = await serveMedia(t, { size: bytes.length, read: () => Readable.from(bytes) }, use);
    const response = await request(url, { headers: { origin: 'https://other.example' } });
    assert.equal(await response.text(), '0123456789');
    assert.deepEqual([response.headers.get('content-type'), response.headers.get('content-disposition')],
      [type, disposition]);
  });
}

for (const fault of ['open', 'read', 'empty', 'overrun']) {
  test(`E5a-2: ${fault} failure before first byte returns a private empty 500`, async t => {
    const source = new Readable({ read() {
      if (fault === 'read') return this.destroy(new Error(key));
      if (fault === 'overrun') this.push(bytes);
      this.push(null);
    } });
    source.on('error', error => assert.equal(error.message, key));
    t.after(() => { source.destroy(); });
    const url = await serveMedia(t, { size: bytes.length, read() {
      if (fault === 'open') throw new Error(key);
      return source;
    } }, 'download');
    const response = await request(url, { headers: { range: 'bytes=2-4' }, signal: AbortSignal.timeout(2000) });
    assert.equal(response.status, 500);
    assert.equal(await response.text(), '');
    assert.equal(response.headers.get('content-range'), null);
    assert.equal(response.headers.get('content-disposition'), null);
    if (fault !== 'open') assert.ok(source.closed);
  });
}

for (const stop of ['client cancel', 'read error', 'short read']) {
  test(`E5a-2: streams first bytes and closes on ${stop}`, async t => {
    const source = new PassThrough({ autoDestroy: false });
    source.on('error', error => assert.equal(error.message, key));
    t.after(() => { source.destroy(); });
    source.write(bytes.subarray(0, 2));
    const url = await serveMedia(t, { size: bytes.length, read: () => source });
    const response = await request(url, { signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
    const reader = response.body?.getReader();
    assert.ok(reader);
    assert.deepEqual((await reader.read()).value, new Uint8Array(bytes.subarray(0, 2)));
    if (stop === 'client cancel') await reader.cancel();
    else {
      if (stop === 'read error') source.emit('error', new Error(key));
      else source.end();
      await assert.rejects(reader.read(), TypeError);
    }
    await t.waitFor(() => assert.ok(source.closed));
  });
}

test('E5a-2: disconnect while waiting for the first byte closes the reader', async t => {
  const source = new PassThrough();
  t.after(() => { source.destroy(); });
  const read = t.mock.fn(() => source);
  const url = await serveMedia(t, { size: bytes.length, read });
  const controller = new AbortController();
  const request = fetch(url, { signal: controller.signal });
  try { await t.waitFor(() => assert.equal(read.mock.callCount(), 1)); }
  finally { controller.abort(); }
  await assert.rejects(request, { name: 'AbortError' });
  await t.waitFor(() => assert.ok(source.closed));
});

test('E5a-2: a connection lost before sending never opens the object', async t => {
  const read = t.mock.fn(() => Readable.from(bytes));
  const url = await serveMedia(t, { size: bytes.length, read }, 'playback', reply => reply.raw.destroy());
  await assert.rejects(fetch(url), TypeError);
  assert.equal(read.mock.callCount(), 0);
});

test('E5a-2: release the reader after the last requested byte without waiting for EOF', async t => {
  const source = new PassThrough({ autoDestroy: false, objectMode: true });
  t.after(() => { source.destroy(); });
  const prefix = Buffer.alloc(128 * 1024, 0xff);
  source.write(prefix);
  source.write(bytes);
  const url = await serveMedia(t, { size: prefix.length + bytes.length, read: () => source });
  const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.concat([prefix, bytes]));
  await t.waitFor(() => assert.ok(source.closed));
});

test('E5a-2: the server survives a cleanup error after the last byte', async t => {
  async function* chunks() {
    try { yield bytes.subarray(1, 4); }
    finally {
      assert.ok(source.listenerCount('error') > 0);
      await Promise.reject(new Error(key));
    }
  }
  const source = Readable.from(chunks(), { highWaterMark: 0 });
  const url = await serveMedia(t, { size: bytes.length, read: () => source });
  assert.equal(await (await request(url, { headers: { range: 'bytes=1-3' } })).text(), '123');
  await t.waitFor(() => assert.ok(source.closed));
  assert.equal((await request(url, { method: 'HEAD' })).status, 200);
});

for (const stop of ['a read error', 'an early end', 'an early close', 'complete', 'late error']) {
  const complete = stop === 'complete' || stop === 'late error';
  const name = complete ? `a full buffer drains without truncation${stop === 'late error' ? ' after a read error' : ''}`
    : `${stop} interrupts drain while the client stays paused`;
  test(`E5a-2: ${name}`, async t => {
    const data = Buffer.alloc(16 * 1024 * 1024, 0xff);
    const size = complete ? data.length : data.length + 1;
    const source = new Transform({ autoDestroy: false, transform(_chunk, _enc, done) { done(new Error(key)); } });
    source.push(data);
    let res!: ServerResponse;
    const url = await serveMedia(t, { size, read: () => source }, 'playback', reply => { res = reply.raw; });
    const [client] = await once(get(url, { headers: { range: 'bytes=0-' } }), 'response');
    try {
      client.pause();
      assert.equal(client.statusCode, 206);
      assert.ok(complete ? res.writableLength > 0 : res.writableNeedDrain);
      if (stop === 'a read error') source.write(bytes);
      else if (stop === 'late error') source.emit('error', new Error(key));
      else if (stop === 'an early close') source.destroy();
      else source.push(null);
      if (complete) await t.waitFor(() => assert.ok(source.closed && res.listenerCount('drain') === 0));
      if (complete) await assert.doesNotReject(async () => assert.ok(data.equals(await buffer(client))));
      await t.waitFor(() => assert.ok(source.closed && res.closed));
      if (stop === 'a read error') assert.ok(source.errored);
      if (stop === 'an early end') assert.ok(source.readableEnded);
      assert.equal(res.listenerCount('drain'), 0);
    } finally { client.destroy(); }
  });
}
