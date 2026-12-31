import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { tapActivationTrial } from '../../../apps/api/nfc-checkin/tap-activation.ts';
import { createBootContact } from '../sen21274.mjs';

const site = { station: 'entry', gym: 'north' };

test('BOOT delivers one synthetic HTTPS token to the selected phone', () => {
  const boot = createBootContact(site);
  const tap = boot.press('A');
  assert.ok(tap?.phone === 'A' && /^https:\/\/tap\.invalid\/[a-f0-9]{64}$/.test(tap.address));
});

function digest({ address }) {
  const token = new URL(address).pathname.slice(1);
  return createHash('sha256').update(token).digest('hex');
}

test('release binds confirmed evidence to the issue request digest only', async () => {
  const boot = createBootContact({ ...site, now: () => 1234 });
  const tokenHash = digest(boot.press('B'));
  boot.release('B', true);
  const report = await boot.readContact(tokenHash);
  assert.deepEqual(report, { ...site, tokenHash, touchedAt: 1234, evidence: 'confirmed' });
  assert.equal(await boot.readContact('0'.repeat(64)), undefined);
});

function trial(ttl = 15000) {
  let at = 1000;
  const now = () => at;
  const boot = createBootContact({ ...site, now });
  const receive = tapActivationTrial(new Map([[site.station, site.gym]]), ttl, now);
  return { ...boot, receive, elapsed(ms) { at = 1000 + ms; } };
}

function post(tokenHash) {
  return { ...site, tokenHash, kind: 'POST', session: 'verified' };
}

test('both arrival orders expire at 15 or 30 seconds from press', async t => {
  for (const ttl of [15000, 30000]) {
    for (const browserFirst of [false, true]) {
      await t.test(`${ttl} browserFirst=${browserFirst}`, () => checkExpiry(ttl, browserFirst));
    }
  }
});

async function checkExpiry(ttl, browserFirst) {
  const outcomes = [];
  for (const delay of [ttl - 1, ttl, ttl + 1]) {
    const t = trial(ttl);
    const key = digest(t.press('A'));
    t.elapsed(500);
    t.release('A', true);
    const contact = { ...await t.readContact(key), kind: 'contact' };
    const [early, late] = browserFirst ? [post(key), contact] : [contact, post(key)];
    assert.equal(t.receive(early), 'waiting');
    t.elapsed(delay);
    outcomes.push(t.receive(late));
  }
  assert.deepEqual(outcomes, ['activated', 'rejected', 'rejected']);
}

test('holding BOOT sends no second address and replay cannot activate twice', async () => {
  const t = trial();
  const key = digest(t.press('A'));
  t.elapsed(450);
  assert.ok(t.press('A') === undefined);
  t.release('A', true);
  const contact = { ...await t.readContact(key), kind: 'contact' };
  assert.equal(contact.touchedAt, 1000);
  assert.deepEqual([contact, post(key), contact, post(key)].map(t.receive),
    ['waiting', 'activated', 'rejected', 'rejected']);
  t.elapsed(600);
  assert.ok(digest(t.press('A')) !== key);
});

test('two phones can open consecutive taps in reverse order', async () => {
  const t = trial();
  const a = digest(t.press('A'));
  t.release('A', true);
  t.elapsed(1);
  const second = t.press('B');
  assert.equal(second.phone, 'B');
  const b = digest(second);
  assert.ok(a !== b);
  t.release('B', true);
  for (const key of [b, a]) {
    t.elapsed(key === b ? 200 : 14999);
    assert.equal(t.receive(post(key)), 'waiting');
    const report = await t.readContact(key);
    assert.equal(report?.touchedAt, key === b ? 1001 : 1000);
    assert.equal(t.receive({ ...report, kind: 'contact' }), 'activated');
  }
});

test('missing or negative confirmation never authorizes a tap', async () => {
  for (const confirmed of [false, undefined, 'yes']) {
    const t = trial();
    const key = digest(t.press('A'));
    t.release('A', confirmed);
    const report = await t.readContact(key);
    assert.equal(report.evidence, 'unconfirmed');
    assert.equal(t.receive({ ...report, kind: 'contact' }), 'rejected');
    assert.equal(t.receive(post(key)), 'rejected');
  }
});

test('staggered overlap rejects both addresses in either release order', async () => {
  for (const order of ['AB', 'BA']) {
    const t = trial();
    const a = digest(t.press('A'));
    t.elapsed(5);
    const b = digest(t.press('B'));
    assert.ok(a !== b);
    for (const phone of order) t.release(phone, phone === 'A');
    const reports = await Promise.all([t.readContact(a), t.readContact(b)]);
    assert.deepEqual(reports.map(r => r.evidence), ['overlap', 'overlap']);
    for (const report of reports) {
      assert.equal(t.receive(post(report.tokenHash)), 'waiting');
      assert.equal(t.receive({ ...report, kind: 'contact' }), 'rejected');
    }
  }
});

test('a stray or repeated release cannot confirm another contact', async () => {
  const t = trial();
  const key = digest(t.press('A'));
  assert.doesNotThrow(() => t.release('B', true));
  t.release('A', false);
  assert.doesNotThrow(() => t.release('A', true));
  assert.equal((await t.readContact(key)).evidence, 'unconfirmed');
});

test('only A and B can receive an address', () => {
  const { press } = trial();
  for (const phone of [undefined, '', 'C', {}]) assert.ok(press(phone) === undefined);
});

test('an early issue request waits for final evidence, including later overlap', async () => {
  const t = trial();
  const key = digest(t.press('A'));
  assert.equal(t.receive(post(key)), 'waiting');
  const pending = t.readContact(key, new AbortController().signal);
  t.elapsed(10);
  t.press('B');
  t.release('A', true);
  const report = await pending;
  assert.equal(report?.evidence, 'overlap');
  assert.equal(t.receive({ ...report, kind: 'contact' }), 'rejected');
});

test('aborting an early lookup returns no evidence without cancelling another reader', async () => {
  const t = trial();
  const key = digest(t.press('A'));
  const stop = new AbortController();
  const cancelled = t.readContact(key, stop.signal);
  const other = t.readContact(key, new AbortController().signal);
  stop.abort();
  assert.equal(await Promise.race([cancelled, setImmediate('pending')]), undefined);
  t.release('A', true);
  assert.equal(await t.readContact(key, stop.signal), undefined);
  assert.equal((await other).evidence, 'confirmed');
});

test('a reader cannot change unconfirmed evidence for the next request', async () => {
  const t = trial();
  const key = digest(t.press('B'));
  t.release('B', false);
  Reflect.set(await t.readContact(key), 'evidence', 'confirmed');
  assert.equal((await t.readContact(key)).evidence, 'unconfirmed');
});

test('login cannot revive a spent token but a new tap works', async () => {
  const t = trial();
  const first = digest(t.press('A'));
  t.release('A', true);
  const address = post(first);
  assert.equal(t.receive({ ...address, session: 'anonymous' }), 'rejected');
  assert.equal(t.receive({ ...address, kind: 'login-return' }), 'ignored');
  assert.equal(t.receive({ ...await t.readContact(first), kind: 'contact' }), 'rejected');
  assert.equal(t.receive(address), 'rejected');
  t.elapsed(100);
  const next = digest(t.press('A'));
  t.release('A', true);
  assert.equal(t.receive({ ...post(next), kind: 'preview' }), 'ignored');
  assert.equal(t.receive(post(next)), 'waiting');
  assert.equal(t.receive({ ...await t.readContact(next), kind: 'contact' }), 'activated');
});
