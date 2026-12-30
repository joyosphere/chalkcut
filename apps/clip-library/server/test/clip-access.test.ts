import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Part, StoredObject } from '../src/modules/clip-uploads/contracts.js';
import { ClipUploads } from '../src/modules/clip-uploads/clip-uploads.js';
import type { Grant } from '../src/modules/clip-access/contracts.js';
import { ClipAccess } from '../src/modules/clip-access/clip-access.js';

const a = '00000000-0000-4000-8000-00000000000a', b = '00000000-0000-4000-8000-00000000000b';
const minute = 60_000, hour = 60 * minute, day = 24 * hour, week = 7 * day, lifetime = 15 * minute;
const capturedAt = Date.parse('2026-12-09T02:00:00Z');
// Each object's confirmed storage time. Only the original's starts the 7 days.
const stored = { thumbnail: capturedAt + 5 * minute, original: capturedAt + 10 * minute };
const boundary = stored.original + week;
const keys = { thumbnail: 'private/a/poster.jpg', original: 'private/a/clip.mp4' };
const uses = ['thumbnail', 'playback', 'download'] as const;
const urlOf = (grant: Grant) => (grant.status === 'ready' ? grant.url : grant.status);

function fixture(urlLifetimeMs?: number) {
  const receipts = new Map<string, StoredObject>();
  const owners = new Map([['S1', a], ['S2', b]]);
  const uploads = new ClipUploads({
    storedObject: (id, part) => receipts.get(`${id}/${part}`),
    registration: (_gym, _day, sticker) => {
      const owner = owners.get(sticker);
      return owner ? { verifiedMemberId: owner, registeredAt: new Date(capturedAt - hour) } : undefined;
    },
  });
  const signed: { key: string; until: number }[] = [];
  const clock = { now: stored.original };
  const access = new ClipAccess({
    uploads, now: () => clock.now, urlLifetimeMs,
    sign: async (key, until) => { signed.push({ key, until: until.getTime() }); return `signed:${key}`; },
  });
  function store(part: Part, patch: Partial<StoredObject> = {}, id = 'clip-a') {
    receipts.set(`${id}/${part}`, {
      gym: 'gym-a', sticker: 'S1', capturedAt: new Date(capturedAt), storedAt: new Date(stored[part]), key: keys[part],
      ...patch,
    });
    uploads.sync(id, part);
  }
  return { access, store, signed, clock };
}

test('W7-1 the owner lists and opens a clip until just before 7 days from original storage', async () => {
  const { access, store, signed, clock } = fixture();
  store('thumbnail');
  store('original');
  clock.now = boundary - 1;
  assert.deepEqual(access.list(a), { status: 'ok', clips: [{ id: 'clip-a', status: 'ready', expiresAt: boundary }] });
  const urls: string[] = [];
  for (const use of uses) urls.push(urlOf(await access.grant(a, 'clip-a', use)));
  assert.deepEqual(urls, [`signed:${keys.thumbnail}`, `signed:${keys.original}`, `signed:${keys.original}`]);
  assert.deepEqual(signed.map(({ key }) => key), [keys.thumbnail, keys.original, keys.original]);
});

test('W7-2 from exactly 7 days on, the clip leaves the list and every use is expired', async () => {
  const { access, store, signed, clock } = fixture();
  store('thumbnail');
  store('original');
  for (const now of [boundary, boundary + 1, boundary + 30 * day]) {
    clock.now = now;
    assert.deepEqual(access.list(a), { status: 'ok', clips: [] });
    for (const use of uses) assert.deepEqual(await access.grant(a, 'clip-a', use), { status: 'expired' });
  }
  assert.deepEqual(signed, []);
});

test('W7-3 a URL issued near the boundary stops working at the boundary', async () => {
  const { access, store, signed, clock } = fixture();
  store('thumbnail');
  store('original');
  clock.now = boundary - 10 * minute; // Closer than the 15-minute default URL lifetime.
  for (const use of uses) {
    const url = `signed:${use === 'thumbnail' ? keys.thumbnail : keys.original}`;
    assert.deepEqual(await access.grant(a, 'clip-a', use), { status: 'ready', url, validUntil: boundary });
  }
  assert.deepEqual(signed.map(({ until }) => until), [boundary, boundary, boundary]);
});

test('a replayed original receipt does not restart the 7 days', async () => {
  const { access, store, clock } = fixture();
  store('thumbnail');
  store('original');
  clock.now = boundary - minute;
  store('original', { storedAt: new Date(clock.now) }); // The same object, confirmed again.
  assert.deepEqual(access.list(a), { status: 'ok', clips: [{ id: 'clip-a', status: 'ready', expiresAt: boundary }] });
  clock.now = boundary;
  assert.deepEqual(await access.grant(a, 'clip-a', 'playback'), { status: 'expired' });
});

test('an unreadable original storage time keeps the clip closed', async () => {
  const { access, store, signed } = fixture();
  store('thumbnail');
  store('original', { storedAt: new Date(Number.NaN) });
  assert.deepEqual(access.list(a), { status: 'ok', clips: [] });
  for (const use of uses) assert.deepEqual(await access.grant(a, 'clip-a', use), { status: 'expired' });
  assert.deepEqual(signed, []);
});

test('W7-4 another member gets the same refusal as for an unknown clip ID', async () => {
  const { access, store, signed, clock } = fixture();
  store('thumbnail');
  store('original');
  // The owner asks first, so state shared between sessions would leak below.
  assert.equal(urlOf(await access.grant(a, 'clip-a', 'playback')), `signed:${keys.original}`);
  assert.deepEqual(access.list(a), { status: 'ok', clips: [{ id: 'clip-a', status: 'ready', expiresAt: boundary }] });
  for (const now of [stored.original, boundary]) {
    clock.now = now;
    for (const use of uses) {
      const theirs = await access.grant(b, 'clip-a', use);
      assert.deepEqual(theirs, await access.grant(b, 'no-such-clip', use));
      assert.deepEqual(theirs, { status: 'denied' });
    }
    assert.deepEqual(access.list(b), { status: 'ok', clips: [] });
  }
  assert.equal(signed.length, 1);
});

for (const session of [undefined, '']) {
  test(`W7-5 a request without a member session is refused: ${JSON.stringify(session)}`, async () => {
    const { access, store, signed } = fixture();
    store('thumbnail');
    store('original');
    assert.deepEqual(access.list(session), { status: 'denied' });
    for (const use of uses) assert.deepEqual(await access.grant(session, 'clip-a', use), { status: 'denied' });
    assert.deepEqual(signed, []);
  });
}

test('W7-6 a thumbnail-only clip is listed as preparing and opens only its thumbnail', async () => {
  const { access, store, clock } = fixture();
  store('thumbnail');
  for (const now of [stored.thumbnail, stored.thumbnail + 30 * day]) { // No original yet, so no 7 days.
    clock.now = now;
    assert.deepEqual(access.list(a), { status: 'ok', clips: [{ id: 'clip-a', status: 'preparing' }] });
    const thumbnail = { status: 'ready', url: `signed:${keys.thumbnail}`, validUntil: now + lifetime };
    assert.deepEqual(await access.grant(a, 'clip-a', 'thumbnail'), thumbnail);
    for (const use of ['playback', 'download'] as const) {
      assert.deepEqual(await access.grant(a, 'clip-a', use), { status: 'denied' });
    }
  }
  store('original', { storedAt: new Date(clock.now) }); // The original, not the thumbnail, starts the 7 days.
  assert.deepEqual(access.list(a), { status: 'ok', clips: [{ id: 'clip-a', status: 'ready', expiresAt: clock.now + week }] });
});

test('W7-7 a clip that W6 withheld is in no list and opens for no one', async () => {
  const { access, store, signed } = fixture();
  store('thumbnail');
  store('original');
  assert.deepEqual(access.list(a), { status: 'ok', clips: [{ id: 'clip-a', status: 'ready', expiresAt: boundary }] });
  // B's clip claims A's original key, and nobody registered sticker S9.
  store('thumbnail', { sticker: 'S2', key: 'private/b/poster.jpg' }, 'clip-b');
  store('original', { sticker: 'S2' }, 'clip-b');
  store('thumbnail', { sticker: 'S9', key: 'private/c/poster.jpg' }, 'clip-c');
  for (const member of [a, b]) {
    assert.deepEqual(access.list(member), { status: 'ok', clips: [] });
    for (const id of ['clip-a', 'clip-b', 'clip-c']) {
      for (const use of uses) assert.deepEqual(await access.grant(member, id, use), { status: 'denied' });
    }
  }
  assert.deepEqual(signed, []);
});

test('W7-8 no refusal signs a URL or returns a private object key', async () => {
  const { access, store, signed, clock } = fixture();
  store('thumbnail');
  store('original');
  store('thumbnail', { key: 'private/a/pending.jpg' }, 'clip-p');
  assert.doesNotMatch(JSON.stringify(access.list(a)), /private\//);
  const refusals = [
    () => access.list(undefined),
    () => access.grant(undefined, 'clip-a', 'download'),
    () => access.grant(b, 'clip-a', 'playback'),
    () => access.grant(a, 'no-such-clip', 'thumbnail'),
    () => access.grant(a, 'clip-p', 'download'),
    ...uses.map((use) => () => { clock.now = boundary; return access.grant(a, 'clip-a', use); }),
  ];
  for (const refuse of refusals) assert.deepEqual(Object.keys(await refuse()), ['status']);
  assert.deepEqual(signed, []);
});

test('a configured URL lifetime replaces the default, and an unusable one is refused', async () => {
  const { access, store, clock } = fixture(5 * minute);
  store('thumbnail');
  const thumbnail = { status: 'ready', url: `signed:${keys.thumbnail}`, validUntil: clock.now + 5 * minute };
  assert.deepEqual(await access.grant(a, 'clip-a', 'thumbnail'), thumbnail);
  for (const unusable of [0, -minute, Number.NaN, Number.POSITIVE_INFINITY]) assert.throws(() => fixture(unusable), RangeError);
});
