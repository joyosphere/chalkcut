import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { listMemberClips } from '../src/modules/clip-access/member-clips.js';
import { confirmClipStorage } from '../src/modules/clip-uploads/confirm-clip-storage.js';
import type { Part, StoredMarkerObject, StoredObject } from '../src/modules/clip-uploads/contracts.js';
import { recordReceipt } from '../src/modules/clip-uploads/record-receipt.js';
import { capture, clipId, evidence, issue, member, midnight, now, other, register, seed, stored } from './fixtures/receipts.js';
import { db, peer, race, read } from './support/receipt-db.js';

beforeEach(() => seed(db));

function send(id: string, part: Part = 'original', patch: Partial<StoredObject> = {}, pool = db) {
  const receipt = { gym: 'east', sticker: 'A', capturedAt: capture, storedAt: stored, key: id + part, owner: other, ...patch };
  return recordReceipt({ db: pool, now }, id, part, receipt);
}

async function clip(id = 'x', expected = member) {
  return (await read.query(`SELECT user_id = $2 AS owned, blocked_reason AS reason
    FROM clips WHERE id = $1`, [id, expected])).rows[0];
}

async function objects(id = 'x') {
  return (await read.query(`SELECT part, stored_at, key = clip_id || part AS matched
    FROM clip_objects WHERE clip_id = $1 ORDER BY part`, [id])).rows;
}

const original = { part: 'original', stored_at: stored, matched: true };
const thumbnail = { part: 'thumbnail', stored_at: now(), matched: true };
const owned = { owned: true, reason: null };

for (const first of ['thumbnail', 'original'] as const) {
  test(`E4b-1: ${first} first, replay through another connection`, async () => {
    const arrive = (part: Part) => send('x', part, { storedAt: part === 'thumbnail' ? now() : stored });
    await arrive(first);
    assert.deepEqual(await objects(), [first === 'thumbnail' ? thumbnail : original]);
    await arrive(first === 'thumbnail' ? 'original' : 'thumbnail');
    await send('x', 'original', { storedAt: now() }, peer);
    await send('x', 'thumbnail', {}, peer);
    assert.deepEqual(await clip(), owned);
    assert.deepEqual(await objects(), [original, thumbnail]);
  });
}

test('E4b-1: racing retries keep the first confirmation', async () => {
  await race(() => send('x'), () => send('x', 'original', { storedAt: now() }, peer));
  assert.deepEqual(await clip(), owned);
  assert.deepEqual(await objects(), [original]);
});

test('E4b-1: reject blank IDs', async () => {
  await assert.rejects(send(' \t'), RangeError);
  assert.equal((await read.query('SELECT FROM clips')).rowCount, 0);
});

for (const [label, time] of [
  ['invalid', new Date(NaN)], ['future', new Date(+now() + 1)], ['before capture', new Date(+capture - 1)],
] as const) {
  test(`E4b-1: ${label} original stays expired`, async () => {
    await send('x', 'original', { storedAt: time });
    await send('x', 'original', {}, peer);
    assert.deepEqual(await objects(), [{ ...original, stored_at: -Infinity }]);
  });
}

for (const [label, patch] of [
  ['blank key', { key: ' ' }], ['invalid capture', { capturedAt: new Date(NaN) }],
  ['out-of-range capture', { capturedAt: new Date(-8640000000000000) }],
  ['future capture', { capturedAt: new Date(+now() + 1) }],
] as const) {
  test(`E4b-1: ${label} blocks the existing thumbnail`, async () => {
    await send('x', 'thumbnail');
    await assert.doesNotReject(send('x', 'original', patch));
    await send('x', 'thumbnail', {}, peer);
    assert.equal((await clip())?.reason, 'invalid_evidence');
  });
}

test('E4b-2: Seoul midnight changes owner at the exact registration instant', async () => {
  await send('x');
  await send('y', 'thumbnail', { capturedAt: midnight });
  assert.deepEqual(await clip(), owned);
  assert.deepEqual(await clip('y', other), owned);
});

for (const [label, patch] of [
  ['other gym', { gym: 'empty' }], ['other code', { sticker: 'none' }], ['next day', { sticker: 'B', capturedAt: midnight }],
  ['no time', { sticker: 'unknown' }], ['nonfinite', { sticker: 'infinite' }], ['legacy UUID', { sticker: 'legacy' }],
  ['late claim', { capturedAt: new Date(+capture - 1) }],
] as const) {
  test(`E4b-2: ${label} cannot attribute even after replay`, async () => {
    await send('x', 'thumbnail', patch);
    assert.deepEqual(await clip(), { owned: null, reason: 'unattributed' });
    await send('x', 'thumbnail', {}, peer);
    assert.deepEqual(await clip(), { owned: null, reason: 'unattributed' });
  });
}

for (const [label, patch] of [
  ['gym', { gym: 'west' }], ['code', { sticker: 'B' }], ['capture', { capturedAt: new Date(+capture + 1) }],
  ['member', {}], ['other role', { key: 'xthumbnail' }],
] as const) {
  test(`E4b-3: changed ${label} permanently blocks the clip`, async () => {
    await send('x', 'thumbnail');
    if (label === 'member') await db.query('UPDATE sticker_claims SET owner_user_id = $1', [other]);
    await send('x', 'original', patch);
    await send('x', 'thumbnail', {}, peer);
    assert.deepEqual(await clip(), { owned: true, reason: 'evidence_mismatch' });
  });
}

test('E4b-3: reserve replacement keys even after quarantine', async () => {
  await send('x');
  await send('x', 'original', { key: 'second' });
  await send('x', 'original', { key: 'third' }, peer);
  await send('x');
  assert.equal((await clip())?.reason, 'evidence_mismatch');
  const held = { part: null, stored_at: stored, matched: null };
  assert.deepEqual(await objects(), [original, held, held]);
  for (const key of ['second', 'third']) {
    await send(`y${key}`, 'thumbnail', { key });
    assert.equal((await clip(`y${key}`))?.reason, 'key_conflict');
  }
});

test('E4b-3: simultaneous role and foreign key conflicts block both clips', async () => {
  await send('x');
  await send('y');
  await send('x', 'original', { key: 'yoriginal' });
  for (const id of ['x', 'y']) {
    await send(id, 'original', {}, peer);
    assert.equal((await clip(id))?.reason, 'key_conflict');
    assert.deepEqual(await objects(id), [original]);
  }
});

test('E4b-3: two writers racing one key block both members', async () => {
  await race(() => send('x'), () => send('y', 'thumbnail', { key: 'xoriginal', capturedAt: midnight }, peer));
  assert.equal((await clip())?.reason, 'key_conflict');
  assert.equal((await clip('y'))?.reason, 'key_conflict');
  assert.deepEqual(await objects(), [original]);
  assert.deepEqual(await objects('y'), []);
});

test('E4b-3: an unverified receipt still reserves the key', async () => {
  await send('x', 'original', { sticker: 'legacy' });
  await send('y', 'original', { key: 'xoriginal' }, peer);
  assert.equal((await clip('y'))?.reason, 'key_conflict');
  assert.equal((await clip())?.reason, 'unattributed');
});

test('E4b-3: failed object write rolls back and releases the only connection', async () => {
  await db.query('ALTER TABLE clip_objects ADD CONSTRAINT fail_write CHECK (false)');
  try {
    await assert.rejects(send('x'), { code: '23514', constraint: 'fail_write' });
    assert.equal(db.idleCount, 1);
    assert.equal(await clip(), undefined);
    assert.deepEqual(await objects(), []);
  } finally { await read.query('ALTER TABLE clip_objects DROP CONSTRAINT fail_write'); }
  await send('x');
  assert.deepEqual(await clip(), owned);
});

function marked(
  id: string, patch: Partial<StoredMarkerObject> & { sticker?: string } = {}, part: Part = 'thumbnail', pool = db,
) {
  const receipt = { gym: 'east', markerId: 0, capturedAt: capture, storedAt: stored, key: id + part, ...patch };
  return recordReceipt({ db: pool, now }, id, part, receipt);
}

async function visible(user: string) {
  return (await listMemberClips({ db: read, now }, user)).map(card => card.id);
}

test('B5a-1: same marker across gyms and Seoul midnight belongs only to each registered member', async () => {
  await register(db, await issue(db));
  await register(db, await issue(db, 0, capture, 'west'), { gym: 'west', user: other });
  await register(db, await issue(db, 0, midnight), { day: '2026-12-14', at: midnight, user: other });
  assert.equal(await marked('east'), undefined);
  await marked('west', { gym: 'west' });
  await marked('tomorrow', { capturedAt: midnight });
  assert.deepEqual(await visible(member), ['east']);
  assert.deepEqual(await visible(other), ['tomorrow', 'west']);
});

test('B5a-1: marker 49 just before, at and just after registration', async () => {
  await register(db, await issue(db, 49, new Date(+capture - 2)));
  for (const delta of [-1, 0, 1]) {
    await marked(String(delta), { markerId: 49, capturedAt: new Date(+capture + delta) });
  }
  assert.deepEqual(await visible(member), ['1', '0']);
  assert.deepEqual(await visible(other), []);
});

test('B5a-1: no fallback to another day, gym, QR, unverified or pre-issue claim', async () => {
  await register(db, await issue(db));
  await register(db, await issue(db, 1), { gym: 'west' });
  await register(db, await issue(db, 2), { day: '2026-12-14' });
  await register(db, await issue(db, 3), { user: null });
  await register(db, await issue(db, 4), { at: new Date(+capture - 1) });
  await marked('wrong-day', { capturedAt: midnight, sticker: 'A' });
  await marked('wrong-gym', { gym: 'west', sticker: 'A' });
  for (const markerId of [1, 2, 3, 4, 5]) await marked(String(markerId), { markerId, sticker: 'A' });
  assert.deepEqual(await visible(member), []);
  assert.deepEqual(await visible(other), []);
  assert.equal((await read.query('SELECT FROM clips WHERE sticker_code IS NOT NULL')).rowCount, 0);
});

test('B5a-1: only the issued QR for this marker is recorded even with a different valid sticker', async () => {
  const code = await issue(db);
  await register(db, code, { user: other });
  await marked('x', { sticker: 'A' });
  assert.deepEqual(await visible(member), []);
  assert.deepEqual(await visible(other), ['x']);
  assert.equal((await read.query('SELECT FROM clips WHERE sticker_code = $1', [code])).rowCount, 1);
});

test('B5a-1: invalid marker numbers cannot use a supplied sticker or coerce to zero', async () => {
  await register(db, await issue(db));
  for (const markerId of [null, -1, 50, 0.5, NaN, Infinity]) {
    await marked(String(markerId), { markerId, sticker: 'A' });
  }
  const forged = { gym: 'east', key: 'string', capturedAt: capture, storedAt: stored, markerId: '0', sticker: 'A' };
  await recordReceipt({ db, now }, 'string', 'thumbnail', forged);
  assert.deepEqual(await visible(member), []);
  assert.equal((await read.query("SELECT FROM clips WHERE blocked_reason = 'invalid_evidence'")).rowCount, 7);
});

test('B5a-1: invalid, future or missing capture never uses storage time or a supplied sticker', async () => {
  await register(db, await issue(db, 0, midnight), { day: '2026-12-14', at: midnight });
  for (const capturedAt of [new Date(NaN), new Date(+now() + 1), null]) {
    await assert.doesNotReject(marked(String(capturedAt), { capturedAt, sticker: 'A' }));
  }
  assert.deepEqual(await visible(member), []);
  assert.equal((await read.query('SELECT FROM clips WHERE sticker_code IS NULL AND captured_at IS NULL')).rowCount, 3);
});

test('B5a-2: a late claim and retries on fresh connections never release the first withheld key', async () => {
  const code = await issue(db);
  await marked('x', { sticker: 'A' });
  assert.deepEqual(await clip(), { owned: null, reason: 'unattributed' });
  await register(db, code);
  await marked('x', {}, 'thumbnail', read);
  await marked('x', {}, 'original', read);
  assert.deepEqual(await clip(), { owned: null, reason: 'unattributed' });
  assert.deepEqual((await objects()).map(row => row.part), [null, null]);
  assert.deepEqual(await visible(member), []);
});

for (const first of ['thumbnail', 'original'] as const) {
  test(`B5a-2: ${first} first and replay after restart retain the original deadline`, async () => {
    await register(db, await issue(db));
    await marked('x', {}, first);
    await marked('x', {}, first === 'thumbnail' ? 'original' : 'thumbnail', read);
    await marked('x', { storedAt: now() }, 'original', read);
    const expiresAt = +stored + 168 * 3600000;
    assert.deepEqual(await listMemberClips({ db: read, now }, member), [
      { id: 'x', status: 'ready', gym: 'east', capturedAt: capture.toISOString(), expiresAt },
    ]);
    assert.deepEqual(await visible(other), []);
    assert.deepEqual(await listMemberClips({ db: read, now: () => new Date(expiresAt) }, member), []);
  });
}

test('B5a-2: a different member for the same clip permanently hides both parts', async () => {
  const code = await issue(db);
  await register(db, code);
  await marked('x', { sticker: 'A' });
  assert.deepEqual(await visible(member), ['x']);
  await db.query('UPDATE sticker_claims SET owner_user_id = $1 WHERE code = $2', [other, code]);
  await marked('x', { sticker: 'A' }, 'original', peer);
  await marked('x', { sticker: 'A' }, 'thumbnail', read);
  assert.deepEqual(await clip(), { owned: true, reason: 'evidence_mismatch' });
  assert.deepEqual(await visible(member), []);
  assert.deepEqual(await visible(other), []);
});

test('B5a-2: a matched claim cannot change between lookup and object write', async () => {
  const code = await issue(db);
  await register(db, code);
  await race(() => marked('x'), async () => {
    await peer.query('UPDATE sticker_claims SET owner_user_id = $1 WHERE code = $2', [other, code]);
  });
  assert.deepEqual(await clip(), owned);
});

test('B5a-2: a matched label cannot change between lookup and object write', async () => {
  const code = await issue(db);
  await register(db, code);
  await race(() => marked('x'), async () => {
    await peer.query('UPDATE issued_sticker_labels SET marker_id = 1 WHERE qr_code = $1', [code]);
  });
  assert.deepEqual(await clip(), owned);
});

test('B5a-2: a label lookup failure rolls back instead of withholding the clip', async () => {
  await register(db, await issue(db));
  await db.query('ALTER TABLE issued_sticker_labels RENAME TO unavailable_labels');
  try {
    await assert.rejects(marked('x'), { code: '42P01' });
    assert.equal(await clip(), undefined);
    assert.deepEqual(await objects(), []);
  } finally { await read.query('ALTER TABLE unavailable_labels RENAME TO issued_sticker_labels'); }
  await marked('x');
  assert.deepEqual(await visible(member), ['x']);
});

const notice = { clipId, part: 'thumbnail' } as const;

test('B5b-2: only the authenticated target reaches storage before DB acquisition', async t => {
  const connect = t.mock.method(db, 'connect');
  const calls: unknown[] = [];
  const forged = { ...notice, gym: 'west', sticker: 'A', markerId: 1, key: 'proposed', user: other };
  const result = await confirmClipStorage({ db, now, lookup: async (...args) => {
    calls.push(args);
    await setImmediate();
    assert.equal(connect.mock.callCount(), 0);
    return null;
  } }, 'east', forged);
  assert.deepEqual(calls, [[{ gym: 'east', ...notice }]]);
  assert.equal(result, 'unconfirmed');
  assert.equal(connect.mock.callCount(), 0);
  assert.equal(await clip(clipId), undefined);
});

test('B5b-2: a storage failure is not an unconfirmed object', async t => {
  const connect = t.mock.method(db, 'connect');
  const failure = new Error('storage unavailable');
  await assert.rejects(confirmClipStorage({ db, now, lookup: async () => { throw failure; } }, 'east', notice), failure);
  assert.equal(connect.mock.callCount(), 0);
});

test('B5b-2: only storage evidence determines the committed marker receipt', async t => {
  await register(db, await issue(db, 49), { user: other });
  const connect = t.mock.method(db, 'connect');
  const forged = { ...notice, gym: 'west', markerId: 0, capturedAt: midnight, storedAt: now(), immutableKey: 'proposed' };
  const result = await confirmClipStorage({ db, now, lookup: async () => {
    await setImmediate();
    assert.equal(connect.mock.callCount(), 0);
    return { ...evidence(), key: 'mutable', sticker: 'A', owner: member };
  } }, 'east', forged);
  assert.deepEqual(await clip(clipId, other), owned);
  assert.deepEqual((await read.query('SELECT key, stored_at FROM clip_objects WHERE clip_id = $1', [clipId])).rows,
    [{ key: 'private/thumbnail@version-2', stored_at: stored }]);
  assert.deepEqual(await visible(member), []);
  assert.deepEqual(await visible(other), [clipId]);
  assert.equal(result, 'committed');
});

test('B5b-2: a deferred DB failure at commit rejects and rolls back', async () => {
  await db.query(`ALTER TABLE clip_objects ADD CONSTRAINT fail_commit
    FOREIGN KEY (key) REFERENCES clips(id) DEFERRABLE INITIALLY DEFERRED`);
  try {
    await assert.rejects(confirmClipStorage({ db, now, lookup: async () => evidence() }, 'east', notice),
      { code: '23503', constraint: 'fail_commit' });
    assert.equal(await clip(clipId), undefined);
    assert.deepEqual(await objects(clipId), []);
  } finally { await read.query('ALTER TABLE clip_objects DROP CONSTRAINT fail_commit'); }
});

test('B5b-2: retries retain the first owner and expiry and conceal quarantine', async () => {
  const code = await issue(db, 49);
  await register(db, code);
  const receive = (part: Part, storedAt = stored) => confirmClipStorage({
    db: peer, now, lookup: async () => ({ ...evidence(part), storedAt }),
  }, 'east', { clipId, part });
  const first = await receive('original');
  await receive('thumbnail');
  await receive('original', now());
  const expiresAt = +stored + 168 * 3600000;
  assert.deepEqual(await listMemberClips({ db: read, now }, member), [
    { id: clipId, gym: 'east', capturedAt: capture.toISOString(), status: 'ready', expiresAt },
  ]);
  assert.deepEqual(await visible(other), []);
  assert.deepEqual(await listMemberClips({ db: read, now: () => new Date(expiresAt) }, member), []);
  assert.equal(first, 'committed');
  await db.query('UPDATE sticker_claims SET owner_user_id = $1 WHERE code = $2', [other, code]);
  assert.equal(await receive('thumbnail'), 'committed');
  assert.deepEqual(await clip(clipId), { owned: true, reason: 'evidence_mismatch' });
  assert.deepEqual(await visible(member), []);
  assert.deepEqual(await visible(other), []);
});

test('B5b-2: an unattributed commit remains private after late registration', async () => {
  const code = await issue(db, 49);
  const receive = () => confirmClipStorage({ db, now, lookup: async () => evidence() }, 'east', notice);
  const first = await receive();
  await register(db, code);
  const retry = await receive();
  assert.deepEqual(await clip(clipId), { owned: null, reason: 'unattributed' });
  assert.equal(first, 'committed');
  assert.equal(retry, 'committed');
  assert.deepEqual(await visible(member), []);
});

for (const [label, patch] of [
  ['wrong gym', { gym: 'west' }], ['wrong clip', { clipId: other }], ['wrong part', { part: 'original' }],
  ['no immutable key', { immutableKey: undefined, key: 'mutable' }], ['blank key', { immutableKey: ' \t' }],
  ['NUL key', { immutableKey: 'a\0b' }], ['lossy key', { immutableKey: '\ud800' }],
  ['missing capture', { capturedAt: null }], ['invalid capture', { capturedAt: new Date(NaN) }],
  ['out-of-range capture', { capturedAt: new Date(-8640000000000000) }],
  ['missing storage time', { storedAt: null }], ['invalid storage time', { storedAt: new Date(NaN) }],
  ['numeric capture', { capturedAt: +capture }], ['numeric storage time', { storedAt: +stored }],
  ['before capture', { storedAt: new Date(+capture - 1) }], ['future storage', { storedAt: new Date(+now() + 1) }],
  ['no marker', { markerId: null, sticker: 'A' }], ['negative marker', { markerId: -1 }],
  ['large marker', { markerId: 50 }], ['fractional marker', { markerId: 0.5 }], ['string marker', { markerId: '0' }],
] as const) {
  test(`B5b-2: ${label} is unconfirmed without DB access`, async t => {
    const connect = t.mock.method(db, 'connect');
    const lookup = async () => Object.assign(evidence(), patch);
    const result = confirmClipStorage({ db, now, lookup }, 'east', notice);
    await assert.doesNotReject(result);
    assert.equal(connect.mock.callCount(), 0);
    assert.equal(await result, 'unconfirmed');
    assert.equal((await read.query('SELECT FROM clips')).rowCount, 0);
    assert.deepEqual(await objects(clipId), []);
  });
}
