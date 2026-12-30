import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { issueStickerLabel } from '../checkin.js';
import { gym, notice } from './fixtures/engine-clip-receipts.js';
import { endpoint, receiptApi } from './support/engine-clip-receipts.js';
const json = 'application/json', body = JSON.stringify(notice);
const writer = { authorization: 'Bearer writer' };
async function post(base: string, status: number, payload = body, headers: Record<string, string> = writer, query = '') {
  const response = await fetch(base + endpoint + query, {
    method: 'POST', headers: { 'content-type': json, ...headers }, body: payload, redirect: 'manual',
  });
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.bytes()).length, 0);
  for (const name of response.headers.keys()) {
    assert.ok(['cache-control', 'connection', 'date', 'keep-alive', 'content-length', 'transfer-encoding'].includes(name));
  }
}

for (const generic of [false, true]) {
  test(`B5b-1: both dependencies required (generic=${generic})`, async t => {
    const { start, lookup } = await receiptApi(t);
    for (const omit of ['both', 'storage', 'writer'] as const) {
      const res = await fetch(await start(omit, generic) + endpoint, { method: 'POST', headers: writer, body });
      assert.equal(res.status, 404);
    }
    assert.equal(lookup.mock.callCount(), 0);
    const base = await start(undefined, generic);
    assert.equal((await fetch(base + endpoint, { headers: writer })).status, 404);
    await post(base, 401, body, {});
  });
}

test('B5b-1: session, reader and printer cannot write or inspect storage', async t => {
  const { start, db, lookup, login } = await receiptApi(t);
  const base = await start(), cookie = await login('a'), reader = { authorization: 'Bearer reader' };
  assert.equal((await fetch(`${base}/api/session`, { headers: { cookie } })).status, 204);
  const markers = `${base}/api/engine/active-stickers`;
  assert.equal((await fetch(markers, { headers: reader })).status, 200);
  assert.equal((await fetch(markers, { headers: writer })).status, 401);
  const connect = t.mock.method(db, 'connect');
  for (const headers of [{ cookie }, reader, { authorization: 'Bearer printer' }, { authorization: 'Basic writer' },
    { authorization: 'Bearer writer, Bearer reader' }] as Record<string, string>[]) await post(base, 401, body, headers);
  await post(base, 401, '{', {});
  assert.deepEqual([lookup.mock.callCount(), connect.mock.callCount()], [0, 0]);
});

test('B5b-1: only a single lowercase UUID v4 and part in JSON', async t => {
  const { start, db, lookup } = await receiptApi(t);
  const base = await start(), connect = t.mock.method(db, 'connect');
  const { clipId } = notice;
  for (const id of [clipId.toUpperCase(), clipId.replace('-4', '-5'), clipId.replace('-b', '-7'), `${clipId} `, [clipId]]) {
    await post(base, 400, JSON.stringify({ ...notice, clipId: id }));
  }
  for (const extra of ['member', 'gym', 'qr', 'markerId', 'storedAt', 'url', 'key', 'capturedAt']) {
    await post(base, 400, JSON.stringify({ ...notice, [extra]: 'private' }));
  }
  for (const invalid of ['', '{', 'null', '[]', '{}', body.slice(0, -1), '{"x":{"y":true}}',
    JSON.stringify({ clipId }), JSON.stringify({ ...notice, part: 'video' }),
    `{"part":"original",${body.slice(1)}`, `{"clipId":"other",${body.slice(1)}`]) await post(base, 400, invalid);
  await post(base, 400, body, { ...writer, 'content-type': 'text/plain' });
  await post(base, 400, body, writer, '?gym=west');
  assert.deepEqual([lookup.mock.callCount(), connect.mock.callCount()], [0, 0]);
});

test('B5b-2: verify the authenticated gym before DB access; missing or mismatched objects never write', async t => {
  const { start, db, lookup, evidence } = await receiptApi(t);
  const base = await start(), connect = t.mock.method(db, 'connect');
  const west = { authorization: 'Bearer west' };
  lookup.mock.mockImplementationOnce(async () => null);
  await post(base, 409, body, west);
  lookup.mock.mockImplementationOnce(async target => ({ ...evidence(target), gym }));
  await post(base, 409, body, west);
  assert.deepEqual(lookup.mock.calls.map(c => c.arguments), Array(2).fill([{ gym: 'west', ...notice }]));
  assert.equal(connect.mock.callCount(), 0);
});

test('B5b-2: verifier and storage outages return private 500 without DB access', async t => {
  const { start, db, lookup } = await receiptApi(t);
  const base = await start(), connect = t.mock.method(db, 'connect');
  await post(base, 500, body, { authorization: 'Bearer offline' });
  assert.equal(lookup.mock.callCount(), 0);
  lookup.mock.mockImplementationOnce(async () => { throw Object.assign(Error('private/key'), { statusCode: 404 }); });
  await post(base, 500);
  assert.equal(connect.mock.callCount(), 0);
});

test('B5b-2: no connection during lookup; unattributed receipt commits with private 204', async t => {
  const { start, db, lookup, evidence } = await receiptApi(t);
  const base = await start(), connect = t.mock.method(db, 'connect');
  lookup.mock.mockImplementationOnce(async target => {
    assert.equal(connect.mock.callCount(), 0);
    return evidence(target);
  });
  await post(base, 204);
  assert.equal((await db.query('SELECT blocked_reason FROM clips')).rows[0].blocked_reason, 'unattributed');
});

test('B5b-2: a failed COMMIT returns 500 and no receipt', async t => {
  const { start, db } = await receiptApi(t);
  const base = await start();
  await db.query(`ALTER TABLE clip_objects ADD CONSTRAINT fail_commit
    FOREIGN KEY (key) REFERENCES clips(id) DEFERRABLE INITIALLY DEFERRED`);
  try {
    await post(base, 500);
    assert.equal((await db.query('SELECT FROM clips')).rowCount, 0);
  } finally { await db.query('ALTER TABLE clip_objects DROP CONSTRAINT fail_commit'); }
});

test('B5b-2: 204 conceals attribution and quarantine; retries retain owner and expiry', async t => {
  const { start, db, now, clock, login, lookup, evidence } = await receiptApi(t);
  const base = await start(), a = await login('a'), b = await login('b');
  const list = async (cookie: string) => (await (await fetch(`${base}/api/clips`, { headers: { cookie } })).json()).clips;
  const label = await issueStickerLabel({ db, now }, gym, randomUUID());
  assert.equal(label.status, 'issued');
  const claim = await fetch(`${base}/api/check-in`, { method: 'POST', headers: { cookie: a, 'content-type': json },
    body: JSON.stringify({ code: label.qrCode }) });
  assert.equal(claim.status, 201);
  const original = JSON.stringify({ part: 'original', clipId: notice.clipId });
  await post(base, 204);
  await post(base, 204, original);
  const expiresAt = clock.at + 168 * 3600000;
  clock.at++;
  await post(base, 204, original);
  assert.deepEqual(await list(a), [{ id: notice.clipId, gym, status: 'ready', expiresAt,
    capturedAt: new Date(clock.at - 1).toISOString() }]);
  assert.deepEqual(await list(b), []);
  clock.at = expiresAt;
  assert.deepEqual(await list(a), []);
  lookup.mock.mockImplementationOnce(async target => ({ ...evidence(target), immutableKey: 'private/replacement' }));
  await post(base, 204);
  assert.equal((await db.query('SELECT blocked_reason FROM clips')).rows[0].blocked_reason, 'evidence_mismatch');
});
