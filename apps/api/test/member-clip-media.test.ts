import assert from 'node:assert/strict';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { buildRegistrationApi } from '../checkin.js';
import { mediaSession } from './support/member-clip-media.js';

const endpoint = '/api/clips/media?', id = 'a+1';
const query = (use: string) => `use=${use}&id=a%2B1`;
const uses = ['thumbnail', 'playback', 'download'];
type Session = Awaited<ReturnType<typeof mediaSession>>;
function fetchMedia(s: Session, search: string, cookie: string, mode: string, signal?: AbortSignal) {
  const headers = new Headers({ cookie, 'x-user-id': s.user, origin: 'https://other.example' });
  if (mode === 'Range') headers.set('range', 'bytes=1-2');
  return fetch(s.base + endpoint + search, { headers, method: mode === 'HEAD' ? mode : 'GET', redirect: 'manual', signal });
}
async function request(s: Session, search: string, cookie = s.a, mode = 'GET', signal?: AbortSignal) {
  const res = await fetchMedia(s, search, cookie, mode, signal);
  const body = await res.text(), h = res.headers;
  const exposed = body + [...h.values()].join();
  for (const secret of ['private/', s.user, 'member-a', s.a]) assert.ok(!exposed.includes(secret));
  assert.deepEqual([h.get('location'), h.get('access-control-allow-origin'), h.get('x-sign-in')], [null, null, null]);
  return { result: [res.status, h.get('cache-control'), body], h };
}
const empty = (status: number) => [status, 'no-store', ''];
async function ready(s: Session) {
  await s.part(id, 'thumbnail', new Date(s.stored + 500));
  await s.part(id, 'original');
}

for (const use of uses) {
  test(`E5-2: ready ${use} serves only its own bytes and headers`, async t => {
    const s = await mediaSession(t);
    await ready(s);
    const { result, h } = await request(s, query(use));
    const thumb = use === 'thumbnail';
    assert.deepEqual(result, [200, 'no-store', thumb ? 'JPEG' : 'video']);
    assert.deepEqual(['content-type', 'content-length', 'content-disposition', 'x-content-type-options',
      'cross-origin-resource-policy'].map(name => h.get(name)), [thumb ? 'image/jpeg' : 'video/mp4', thumb ? '4' : '5',
      use === 'download' ? 'attachment; filename="clip.mp4"' : null, 'nosniff', 'same-origin']);
    assert.deepEqual(s.store.opened, [`private/a+1/${thumb ? 'thumbnail' : 'original'}`]);
  });
}

for (const first of ['thumbnail', 'original'] as const) {
  test(`E5-2: ${first} first, then both, including retries`, async t => {
    const s = await mediaSession(t);
    await s.part(id, first);
    const b = await s.login('b');
    const other = await request(s, query('thumbnail'), b);
    const all = async () => Promise.all(uses.map(async use => (await request(s, query(use))).result));
    const before = await all(), keys = s.store.opened.slice();
    await ready(s);
    const jpeg = [200, 'no-store', 'JPEG'], video = [200, 'no-store', 'video'];
    assert.deepEqual([before, await all()], [
      [first === 'thumbnail' ? jpeg : empty(404), empty(404), empty(404)], [jpeg, video, video],
    ]);
    assert.deepEqual(keys, first === 'thumbnail' ? ['private/a+1/thumbnail'] : []);
    assert.deepEqual(other.result, empty(404));
  });
}

for (const reason of ['other member', 'no cookie', 'revoked', 'session expired', 'quarantined']) {
  test(`E5-1: recheck the same addresses for ${reason}`, async t => {
    const s = await mediaSession(t);
    await ready(s);
    const urls = uses.map(query);
    const all = (cookie: string) => Promise.all(urls.map(async url => (await request(s, url, cookie)).result));
    const before = await all(s.a);
    s.store.opened.length = 0;
    let cookie = s.a;
    if (reason === 'other member') cookie = await s.login('b');
    if (reason === 'no cookie') cookie = '';
    if (reason === 'revoked') await s.db.query('UPDATE sessions SET revoked_at = now()');
    if (reason === 'session expired') await s.db.query('UPDATE sessions SET expires_at = $1', [new Date(s.clock.at)]);
    if (reason === 'quarantined') await s.db.query("UPDATE clips SET blocked_reason = 'key_conflict'");
    const status = reason === 'other member' || reason === 'quarantined' ? 404 : 401;
    assert.deepEqual([await all(cookie), s.store.opened], [urls.map(() => empty(status)), []]);
    assert.deepEqual(before.map(r => r[0]), urls.map(() => 200));
  });
}

test('E5-1: generic registration identity is not a member session', async t => {
  const s = await mediaSession(t);
  await ready(s);
  const app = await buildRegistrationApi({ db: s.db, gym: 'theclimb-seongsu',
    now: () => new Date(s.clock.at), authenticate: async () => s.user });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  assert.deepEqual((await request({ ...s, base: await app.getUrl() }, query('playback'))).result, empty(401));
});

test('C9a-2: replay cannot reopen media even with HEAD or Range', async t => {
  const s = await mediaSession(t);
  await ready(s);
  const second = await s.login('a');
  const read = async (cookie: string) => Promise.all(uses.map(async (use, i) =>
    (await request(s, query(use), cookie, ['GET', 'HEAD', 'Range'][i])).result));
  const before = await read(s.a);
  assert.deepEqual(before.map(r => r[0]), [200, 200, 206]);
  s.store.opened.length = 0;
  const res = await fetch(`${s.base}/api/session/logout`, { method: 'POST',
    headers: { cookie: s.a, origin: s.base, 'x-checkin-action': 'sign-out' } });
  assert.deepEqual([await read(s.a), s.store.opened], [uses.map(() => empty(401)), []]);
  assert.equal(res.status, 204);
  assert.deepEqual(await read(second), before);
});

for (const mode of ['GET', 'HEAD', 'Range']) {
  test(`C3-1: ${mode} stops opening the thumbnail at one hour`, async t => {
    const s = await mediaSession(t);
    await s.part(id, 'thumbnail');
    const thumb = () => request(s, query('thumbnail'), s.a, mode);
    s.clock.at = s.stored + 3_600_000 - 1;
    assert.deepEqual((await thumb()).result, mode === 'Range' ? [206, 'no-store', 'PE']
      : [200, 'no-store', mode === 'HEAD' ? '' : 'JPEG']);
    s.store.opened.length = 0;
    s.clock.at++;
    const at = await thumb();
    s.clock.at++;
    assert.deepEqual([at.result, (await thumb()).result, s.store.opened], [empty(404), empty(404), []]);
  });

  test(`C3-1: ${mode} crosses the thumbnail hour while opening storage`, async t => {
    const s = await mediaSession(t);
    await s.part(id, 'thumbnail');
    s.clock.at = s.stored + 3_600_000 - 1;
    const { result, h } = await requestDuringOpen(s, 'thumbnail', mode, () => { s.clock.at++; });
    assert.deepEqual([result, h.get('content-range'), s.store.reads], [empty(404), null, []]);
  });

  test(`E5-1: ${mode} rechecks original storage + 168h`, async t => {
    const s = await mediaSession(t);
    await ready(s);
    const all = () => Promise.all(uses.map(use => request(s, query(use), s.a, mode)));
    s.clock.at = s.stored + 604800000 - 1;
    const before = await all(), reads = s.store.reads.slice();
    s.store.opened.length = 0;
    for (const delta of [1, 2]) {
      s.clock.at += delta;
      assert.deepEqual((await all()).map(r => r.result), uses.map(() => empty(404)));
    }
    assert.deepEqual(s.store.opened, []);
    assert.deepEqual(before.map(r => r.result), ['JPEG', 'video', 'video'].map(body =>
      mode === 'Range' ? [206, 'no-store', body.slice(1, 3)] : [200, 'no-store', mode === 'HEAD' ? '' : body]));
    assert.deepEqual(before.map(({ h }) => h.get('content-length')), mode === 'Range' ? ['2', '2', '2'] : ['4', '5', '5']);
    if (mode === 'Range') assert.deepEqual(before.map(({ h }) => h.get('content-range')),
      ['bytes 1-2/4', 'bytes 1-2/5', 'bytes 1-2/5']);
    if (mode === 'HEAD') assert.deepEqual(reads, []);
  });
}

test('C3-2: a late original reopens media only for its owner for 168 hours', async t => {
  const s = await mediaSession(t);
  await s.part(id, 'thumbnail');
  s.clock.at = s.stored + 7_200_000;
  assert.deepEqual((await request(s, query('thumbnail'))).result, empty(404));
  const original = s.clock.at;
  await s.part(id, 'original', new Date(original));
  s.clock.at += 1000;
  const a = await s.login('a'), b = await s.login('b');
  const all = (cookie: string) => Promise.all(uses.map(async use => (await request(s, query(use), cookie)).result));
  s.clock.at = original + 604_800_000 - 1;
  assert.deepEqual(await all(b), uses.map(() => empty(404)));
  assert.deepEqual(await all(a), ['JPEG', 'video', 'video'].map(body => [200, 'no-store', body]));
  s.clock.at++;
  assert.deepEqual(await all(a), uses.map(() => empty(404)));
});

test('E5-1: an invalid original never falls back to preparing', async t => {
  const s = await mediaSession(t);
  await s.part(id, 'thumbnail');
  await s.part(id, 'original', '-infinity');
  for (const use of uses) assert.deepEqual((await request(s, query(use))).result, empty(404));
  assert.deepEqual(s.store.opened, []);
});

const url = query('playback');
for (const [kind, searches] of Object.entries({
  anonymous: [`${url}&id=x`], duplicate: [`${url}&id=a%2B1`, `${url}&%75se=download`],
  missing: ['id=a%2B1', 'use=playback', 'id=&use=thumbnail'],
  invalid: ['id=%00&use=playback', query('original'), query('toString')],
  forged: ['key=private', 'path=/etc/passwd', 'userId=other', 'filename=x'].map(field => `${url}&${field}`),
})) {
  test(`E5-2: reject ${kind} query before opening storage`, async t => {
    const s = await mediaSession(t);
    await ready(s);
    const anonymous = kind === 'anonymous';
    for (const search of searches) {
      const { result } = await request(s, search, anonymous ? '' : s.a);
      assert.deepEqual(result, empty(anonymous ? 401 : 400), search);
    }
    assert.deepEqual(s.store.opened, []);
  });
}

test('E5-2: opaque IDs cannot supply a key, path or SQL predicate', async t => {
  const s = await mediaSession(t);
  await ready(s);
  for (const value of ['absent', 'private/a+1/original', '../../file', "' OR 1=1 --", 'https://other.example/']) {
    assert.deepEqual((await request(s, `use=playback&id=${encodeURIComponent(value)}`)).result, empty(404));
  }
  assert.deepEqual(s.store.opened, []);
});

for (const fault of ['sessions', 'clips', 'storage']) {
  test(`E5-1: private failure reading ${fault}`, async t => {
    const s = await mediaSession(t);
    await ready(s);
    if (fault === 'storage') s.store.openClipMedia = async key => { s.store.opened.push(key); throw Error(key + s.user); };
    else await s.db.query(`ALTER TABLE ${fault} RENAME TO unavailable`);
    try { assert.deepEqual((await request(s, query('download'))).result, empty(500)); }
    finally { if (fault !== 'storage') await s.db.query(`ALTER TABLE unavailable RENAME TO ${fault}`); }
    assert.deepEqual(s.store.opened, fault === 'storage' ? ['private/a+1/original'] : []);
  });
}

async function requestDuringOpen(s: Session, use: string, mode: string, change: () => Promise<void> | void) {
  const open = s.store.openClipMedia;
  const busyConnections: number[] = [];
  s.store.openClipMedia = async key => {
    const media = await open(key);
    busyConnections.push(s.db.totalCount - s.db.idleCount);
    await change();
    return media;
  };
  try {
    const response = await request(s, query(use), s.a, mode);
    assert.deepEqual(busyConnections, [0], 'open exactly once without holding a database connection');
    return response;
  } finally {
    s.store.openClipMedia = open;
  }
}

for (const mode of ['GET', 'HEAD', 'Range']) {
  for (const use of uses) {
    test(`E5b-2: ${mode} ${use} expires while opening storage`, async t => {
      const s = await mediaSession(t);
      await ready(s);
      const expires = s.stored + 604800000;
      const before = await requestDuringOpen(s, use, mode, () => { s.clock.at = expires - 1; });
      const bytes = use === 'thumbnail' ? 'JPEG' : 'video';
      assert.deepEqual(before.result, mode === 'Range' ? [206, 'no-store', bytes.slice(1, 3)]
        : [200, 'no-store', mode === 'HEAD' ? '' : bytes]);
      assert.equal(before.h.get('content-length'), String(mode === 'Range' ? 2 : bytes.length));
      const reads = s.store.reads.slice();
      const at = await requestDuringOpen(s, use, mode, () => { s.clock.at = expires; });
      assert.deepEqual([at.result, s.store.reads], [empty(404), reads]);
      assert.equal(at.h.get('content-range'), null);
    });
  }
}

for (const reason of ['quarantine', 'ownership change']) {
  test(`E5b-1: ${reason} while opening the original`, async t => {
    const s = await mediaSession(t);
    await ready(s);
    await s.login('b');
    const { result } = await requestDuringOpen(s, 'download', 'Range', async () => {
      if (reason === 'quarantine') await s.db.query("UPDATE clips SET blocked_reason = 'key_conflict'");
      else await s.db.query('UPDATE clips SET user_id = (SELECT id FROM users WHERE id <> $1)', [s.user]);
    });
    assert.deepEqual([result, s.store.reads], [empty(404), []]);
  });
}

test('E5b-1: an original arriving while opening a thumbnail starts its retention limit', async t => {
  for (const remaining of [1, 0]) {
    const s = await mediaSession(t);
    await s.part(id, 'thumbnail');
    const { result } = await requestDuringOpen(s, 'thumbnail', 'GET', async () => {
      s.clock.at = s.stored + 604800000 - remaining;
      await s.part(id, 'original');
    });
    assert.deepEqual([result, s.store.reads], remaining ? [[200, 'no-store', 'JPEG'], [[0, 3]]] : [empty(404), []]);
  }
});

for (const use of uses) {
  test(`E5b-1: reject a replaced ${use} object after open`, async t => {
    const s = await mediaSession(t);
    await ready(s);
    const { result } = await requestDuringOpen(s, use, 'GET', async () => {
      const part = use === 'thumbnail' ? 'thumbnail' : 'original';
      await s.db.query("UPDATE clip_objects SET key = 'private/replacement' WHERE clip_id = $1 AND part = $2", [id, part]);
    });
    assert.deepEqual([result, s.store.reads], [empty(404), []]);
  });
}

async function delayedSession(t: TestContext, source = new PassThrough({ autoDestroy: false, objectMode: true })) {
  t.after(() => { source.destroy(); });
  source.write(Buffer.alloc(0)); // An empty chunk is not the first byte.
  const s = await mediaSession(t, source);
  await ready(s);
  return { s, source };
}

for (const mode of ['GET', 'Range']) {
  test(`C3-1: ${mode} crosses the thumbnail hour before first data`, async t => {
    const source = new PassThrough();
    t.after(() => { source.destroy(); });
    const s = await mediaSession(t, source);
    await s.part(id, 'thumbnail');
    s.clock.at = s.stored + 3_600_000 - 1;
    const response = request(s, query('thumbnail'), s.a, mode, AbortSignal.timeout(3000));
    await t.waitFor(() => assert.equal(s.store.reads.length, 1));
    s.clock.at++;
    source.end(mode === 'Range' ? 'PE' : 'JPEG');
    assert.deepEqual((await response).result, empty(404));
    await t.waitFor(() => assert.ok(source.closed));
  });

  for (const [reason, use] of [
    ['expiry', 'playback'], ['expiry', 'thumbnail'], ['quarantine', 'download'], ['ownership change', 'playback'],
    ['replacement', 'thumbnail'], ['replacement', 'download'], ['DB failure', 'download'],
  ]) {
    test(`E5c-1: ${mode} ${use} handles ${reason} before first data`, async t => {
      const { s, source } = await delayedSession(t);
      if (reason === 'ownership change') await s.login('b');
      const response = request(s, query(use), s.a, mode, AbortSignal.timeout(3000));
      await t.waitFor(() => assert.equal(s.store.reads.length, 1));
      assert.equal(s.db.totalCount - s.db.idleCount, 0);
      if (reason === 'expiry') s.clock.at = s.stored + 604800000;
      if (reason === 'quarantine') await s.db.query("UPDATE clips SET blocked_reason = 'key_conflict'");
      if (reason === 'ownership change') await s.db.query('UPDATE clips SET user_id = (SELECT id FROM users WHERE id <> $1)', [s.user]);
      if (reason === 'replacement') {
        const part = use === 'thumbnail' ? 'thumbnail' : 'original';
        await s.db.query("UPDATE clip_objects SET key = 'private/other' WHERE part = $1", [part]);
      }
      if (reason === 'DB failure') await s.db.query('ALTER TABLE clips RENAME TO unavailable');
      try {
        const bytes = use === 'thumbnail' ? 'JPEG' : 'video';
        source.write(Buffer.from(mode === 'Range' ? bytes.slice(1, 3) : bytes));
        const { result, h } = await response;
        assert.deepEqual(result, empty(reason === 'DB failure' ? 500 : 404));
        assert.deepEqual(['content-range', 'content-disposition', 'content-type'].map(k => h.get(k)), [null, null, null]);
        await t.waitFor(() => assert.ok(source.closed));
      } finally {
        if (reason === 'DB failure') await s.db.query('ALTER TABLE unavailable RENAME TO clips');
      }
    });
  }

  test(`E5c-2: ${mode} checks once on first data and streams without waiting for EOF`, async t => {
    const { s, source } = await delayedSession(t);
    const head = await request(s, url, s.a, 'HEAD');
    assert.deepEqual([head.result, head.h.get('content-length'), s.store.reads], [empty(200), '5', []]);
    const response = fetchMedia(s, url, s.a, mode, AbortSignal.timeout(3000));
    await t.waitFor(() => assert.equal(s.store.reads.length, 1));
    const partial = mode === 'Range', bytes = partial ? 'id' : 'video';
    assert.deepEqual(s.store.reads, [partial ? [1, 2] : [0, 4]]);
    const checks = t.mock.fn();
    s.db.on('acquire', checks);
    s.clock.at = s.stored + 604800000 - 1;
    source.write(Buffer.from(bytes[0]));
    const res = await response;
    assert.deepEqual([res.status, res.headers.get('content-range')], partial ? [206, 'bytes 1-2/5'] : [200, null]);
    assert.ok(res.body);
    const received: Uint8Array[] = [];
    for await (const chunk of res.body) {
      if (!received.length) {
        s.clock.at++;
        source.write(Buffer.from(bytes.slice(1)));
      }
      received.push(chunk);
    }
    assert.deepEqual(Buffer.concat(received), Buffer.from(bytes));
    await t.waitFor(() => assert.ok(source.closed));
    assert.equal(checks.mock.callCount(), 1);
  });
}

async function duringFirstCheck(s: Session, source: PassThrough, response: Promise<Response>, bytes: string,
  interrupt: () => Promise<void>) {
  const gate = await s.db.connect();
  try {
    await gate.query('BEGIN');
    await gate.query('LOCK TABLE clips IN ACCESS EXCLUSIVE MODE');
    const checking = once(s.db, 'acquire').then(() => 'checking');
    source.write(Buffer.from(bytes));
    assert.equal(await Promise.race([checking, response.then(res => res.status)]), 'checking');
    await interrupt();
  } finally {
    await gate.query('ROLLBACK');
    gate.release();
  }
}

for (const stop of ['disconnect', 'read error', 'short read']) {
  test(`E5c-2: ${stop} during the first data check`, async t => {
    const { s, source } = await delayedSession(t);
    const controller = new AbortController();
    const response = fetchMedia(s, url, s.a, 'GET', AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]));
    await t.waitFor(() => assert.equal(s.store.reads.length, 1));
    await duringFirstCheck(s, source, response, stop === 'read error' ? 'video' : 'v', async () => {
      if (stop === 'disconnect') {
        controller.abort();
        await assert.rejects(response, { name: 'AbortError' });
        await t.waitFor(() => assert.ok(source.closed));
      } else if (stop === 'read error') source.destroy(new Error('private/object'));
      else source.end();
    });
    if (stop !== 'disconnect') {
      const res = await response;
      assert.deepEqual([res.status, res.headers.get('cache-control'), await res.text()], empty(500));
      await t.waitFor(() => assert.ok(source.closed));
    }
  });
}

for (const mode of ['GET', 'Range']) {
  for (const fault of ['read error', 'premature destroy', 'error at EOF']) {
    test(`E5c-2: ${mode} rejects ${fault} before the close callback`, async t => {
      const close = Promise.withResolvers<void>();
      const { s, source } = await delayedSession(t, new PassThrough({
        autoDestroy: false, objectMode: true,
        destroy(error, done) { close.promise.then(() => done(error)); },
      }));
      const response = fetchMedia(s, url, s.a, mode, AbortSignal.timeout(3000));
      const bytes = mode === 'Range' ? 'id' : 'video';
      await t.waitFor(() => assert.equal(s.store.reads.length, 1));
      try {
        await duringFirstCheck(s, source, response, fault === 'error at EOF' ? bytes : bytes[0], async () => {
          if (fault === 'error at EOF') {
            source.end();
            await once(source, 'end');
          }
          source.destroy(fault === 'premature destroy' ? undefined : new Error('EIO private/object'));
          assert.ok(source.destroyed && !source.closed);
        });
        const res = await response;
        assert.equal(res.status, 500);
        assert.deepEqual([res.headers.get('content-range'), res.headers.get('content-type'), await res.text()], [null, null, '']);
      } finally { close.resolve(); }
      await t.waitFor(() => assert.ok(source.closed));
    });
  }
}
