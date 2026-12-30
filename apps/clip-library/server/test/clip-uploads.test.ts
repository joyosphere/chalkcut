import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Card, Part, Registration, StoredObject } from '../src/modules/clip-uploads/contracts.js';
import { ClipUploads } from '../src/modules/clip-uploads/clip-uploads.js';

const a = '00000000-0000-4000-8000-000000000001', b = '00000000-0000-4000-8000-000000000002';
const gym = 'gym-a', sticker = 'S1', day = '2026-12-08', id = 'attempt-a';
const capturedAt = new Date('2026-12-08T14:59:59Z'), storedAt = new Date('2026-12-08T15:03:00Z');
const claim = { verifiedMemberId: a, registeredAt: new Date('2026-12-08T14:30:00Z') };
const pending = { id, status: 'preparing', thumbnail: 'poster-a' } satisfies Card;
const ready = { ...pending, status: 'ready', original: 'film-a', originalStoredAt: storedAt } satisfies Card;

type Patch = Partial<StoredObject> & { owner?: string };

function fixture() {
  const receipts = new Map<string, StoredObject>();
  const history = new Map<string, Registration>([[JSON.stringify([gym, day, sticker]), claim]]);
  const uploads = new ClipUploads({
    storedObject: (id, part) => receipts.get(JSON.stringify([id, part])),
    registration: (...scope) => history.get(JSON.stringify(scope)),
  });
  function arrive(part: Part, patch: Patch = {}, clip = id) {
    receipts.set(JSON.stringify([clip, part]), {
      gym, sticker, capturedAt, storedAt, key: part === 'thumbnail' ? 'poster-a' : 'film-a', ...patch,
    });
    uploads.sync(clip, part);
  }
  return { uploads, arrive, history };
}

test('only the verified owner sees the preparing thumbnail, without an original', () => {
  const { uploads, arrive } = fixture();
  arrive('thumbnail', { owner: b });
  assert.deepEqual(uploads.cardsFor(a), [pending]);
  assert.deepEqual(uploads.cardsFor(b), []);
});

test('the original makes the same card ready and retries cannot roll it back', () => {
  const { uploads, arrive } = fixture();
  arrive('thumbnail');
  arrive('original');
  assert.deepEqual(uploads.cardsFor(a), [ready]);
  arrive('thumbnail');
  assert.deepEqual(uploads.cardsFor(a), [ready]);
  arrive('original');
  assert.deepEqual(uploads.cardsFor(a), [ready]);
  assert.deepEqual(uploads.cardsFor(b), []);
});

test('an original alone stays hidden until confirmed thumbnail storage', () => {
  const { uploads, arrive } = fixture();
  arrive('original');
  uploads.sync(id, 'thumbnail'); // A requested key, but the storage source has no receipt.
  assert.deepEqual(uploads.cardsFor(a), []);
  arrive('original');
  arrive('thumbnail');
  assert.deepEqual(uploads.cardsFor(a), [ready]);
});

test('Seoul capture time selects the already registered owner, never the upload day', () => {
  const { uploads, arrive, history } = fixture();
  history.set(JSON.stringify([gym, '2026-12-09', sticker]), {
    verifiedMemberId: b, registeredAt: new Date('2026-12-08T15:01:00Z'),
  });
  for (const part of ['original', 'thumbnail'] as const) arrive(part, { storedAt });
  assert.deepEqual(uploads.cardsFor(a), [ready]);
  assert.deepEqual(uploads.cardsFor(b), []);
  // Seoul has crossed midnight, but B has not registered yet.
  arrive('thumbnail', { capturedAt: new Date('2026-12-08T15:00:30Z'), key: 'poster-b' }, 'before-B');
  assert.deepEqual(uploads.cardsFor(b), []);
  arrive('thumbnail', { capturedAt: new Date('2026-12-08T15:01:00Z'), key: 'poster-c' }, 'after-B');
  assert.deepEqual(uploads.cardsFor(b), [{ id: 'after-B', status: 'preparing', thumbnail: 'poster-c' }]);
});

for (const mismatch of ['legacy UUID', 'unknown gym', 'unknown sticker', 'missing registration time']) {
  test(`unverified attribution hides both objects: ${mismatch}`, () => {
    const { uploads, arrive, history } = fixture();
    arrive('thumbnail');
    const patch: Patch = { owner: a }; // Not evidence even when it exactly matches a real member UUID.
    if (mismatch === 'legacy UUID') {
      const legacy = { owner: a, registeredAt: claim.registeredAt };
      // @ts-expect-error A legacy row without verifiedMemberId must be rejected by the type and runtime contracts.
      history.set(JSON.stringify([gym, day, sticker]), legacy);
    }
    if (mismatch === 'missing registration time') history.set(JSON.stringify([gym, day, sticker]), { ...claim, registeredAt: null });
    if (mismatch === 'unknown gym') patch.gym = 'unregistered-gym';
    if (mismatch === 'unknown sticker') patch.sticker = 'unregistered-sticker';
    arrive('original', patch);
    assert.deepEqual(uploads.cardsFor(a), []);
    assert.deepEqual(uploads.cardsFor(b), []);
    for (const part of ['thumbnail', 'original'] as const) arrive(part, { ...patch, key: `unverified-${part}` }, 'unverified-from-start');
    assert.deepEqual(uploads.cardsFor(a), []);
  });
}

for (const conflict of ['thumbnail key', 'original key', 'same key for both parts', 'capture time', 'gym', 'sticker', 'member']) {
  test(`conflicting evidence withholds the clip despite replay: ${conflict}`, () => {
    const { uploads, arrive, history } = fixture();
    arrive('thumbnail');
    arrive('original');
    const part = conflict === 'thumbnail key' ? 'thumbnail' : 'original';
    const patch: Partial<StoredObject> = {};
    if (conflict.endsWith(' key')) patch.key = 'different-key';
    if (conflict === 'same key for both parts') patch.key = 'poster-a';
    if (conflict === 'capture time') patch.capturedAt = new Date(+capturedAt - 1000);
    if (conflict === 'gym') patch.gym = 'gym-b';
    if (conflict === 'sticker') patch.sticker = 'S2';
    history.set(JSON.stringify([patch.gym ?? gym, day, patch.sticker ?? sticker]), {
      ...claim, verifiedMemberId: conflict === 'member' ? b : a,
    });
    arrive(part, patch);
    assert.deepEqual(uploads.cardsFor(a), []);
    assert.deepEqual(uploads.cardsFor(b), []);
    arrive('thumbnail');
    arrive('original');
    assert.deepEqual(uploads.cardsFor(a), []);
    assert.deepEqual(uploads.cardsFor(b), []);
  });
}

test('an object key attributed to two clips is withheld from both members', () => {
  const { uploads, arrive, history } = fixture();
  arrive('thumbnail');
  arrive('original');
  history.set(JSON.stringify([gym, day, 'S2']), { ...claim, verifiedMemberId: b });
  arrive('thumbnail', { sticker: 'S2', key: 'poster-b' }, 'attempt-b');
  arrive('original', { sticker: 'S2', key: 'poster-a' }, 'attempt-b');
  assert.deepEqual(uploads.cardsFor(a), []);
  assert.deepEqual(uploads.cardsFor(b), []);
});

test('missing capture evidence never leaves a thumbnail visible', () => {
  const { uploads, arrive } = fixture();
  arrive('thumbnail');
  assert.doesNotThrow(() => arrive('original', { capturedAt: new Date(NaN) }));
  assert.deepEqual(uploads.cardsFor(a), []);
});

test('empty clip identifiers or object keys cannot produce a card', () => {
  const { uploads, arrive } = fixture();
  arrive('thumbnail', {}, '');
  assert.deepEqual(uploads.cardsFor(a), []);
  arrive('thumbnail');
  arrive('original', { key: '' });
  assert.deepEqual(uploads.cardsFor(a), []);
});
