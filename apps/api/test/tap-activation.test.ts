import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tapActivationTrial } from '../nfc-checkin/tap-activation.js';
import { contact, first, post, second, stations } from './fixtures/taps.js';

function trial(ttl: 15000 | 30000) {
  let now: number = contact.touchedAt;
  const receive = tapActivationTrial(stations, ttl, () => now);
  return (elapsed: number, input: Parameters<typeof receive>[0]) => {
    now = contact.touchedAt + elapsed;
    return receive(input);
  };
}

for (const order of ['contact first', 'browser first']) {
  const [early, late] = order === 'contact first' ? [contact, post] : [post, contact];

  test(`L1 waits for both inputs: ${order}`, () => {
    const send = trial(15000);
    assert.deepEqual([send(100, early), send(200, late)], ['waiting', 'activated']);
  });

  test(`L1 compares delayed arrivals from the original touch: ${order}`, () => {
    const decisions = [14999, 15000, 15001, 20000, 29999, 30000, 30001].map(delay =>
      ([15000, 30000] as const).map(ttl => {
        const send = trial(ttl);
        send(5000, early);
        return send(delay, late);
      }));
    assert.deepEqual(decisions, [
      ['activated', 'activated'], ['rejected', 'activated'], ['rejected', 'activated'],
      ['rejected', 'activated'], ['rejected', 'activated'], ['rejected', 'rejected'], ['rejected', 'rejected'],
    ]);
  });

  for (const evidence of ['unconfirmed', 'overlap'] as const) {
    test(`L1 closes ${evidence} evidence: ${order}`, () => {
      const send = trial(15000);
      const event = { ...contact, evidence };
      const inputs = early === contact ? [event, post] : [post, event];
      assert.deepEqual([...inputs, contact, post].map(input => send(500, input)),
        [early === contact ? 'rejected' : 'waiting', 'rejected', 'rejected', 'rejected']);
    });
  }

  for (const session of ['anonymous', 'unverified'] as const) {
    test(`L1 blocks login retry for ${session}: ${order}`, () => {
      const send = trial(15000);
      const request = { ...post, session };
      const inputs = early === contact ? [contact, request] : [request, contact];
      assert.deepEqual([...inputs, { ...first, kind: 'login-return' } as const, post, contact].map(input => send(500, input)),
        [early === contact ? 'waiting' : 'rejected', 'rejected', 'ignored', 'rejected', 'rejected']);
      assert.equal(send(2000, { ...contact, ...second, touchedAt: 3000 }), 'waiting');
      assert.equal(send(2100, { ...post, ...second }), 'activated');
    });
  }

  test(`L1 separates different digests: ${order}`, () => {
    const send = trial(15000);
    send(100, early);
    assert.equal(send(200, { ...late, ...second }), 'waiting');
  });

  test(`L1 rejects a second registered station for one address: ${order}`, () => {
    const send = trial(15000);
    send(100, early);
    assert.equal(send(200, { ...late, station: 'desk' }), 'rejected');
    assert.equal(send(300, late), 'rejected');
  });

  test(`L1 rejects replay: ${order}`, () => {
    const send = trial(15000);
    assert.deepEqual([early, late, early, late].map(input => send(200, input)),
      ['waiting', 'activated', 'rejected', 'rejected']);
  });
}

const invalid = [{ station: 'unknown' }, { gym: 'south' }, { tokenHash: 'g'.repeat(64) }, { tokenHash: '' }];
test('L1 rejects unknown stations, the wrong gym and malformed digests even when both inputs agree', () => {
  for (const change of invalid) {
    const send = trial(30000);
    assert.equal(send(100, { ...contact, ...change }), 'rejected');
    assert.equal(send(200, { ...post, ...change }), 'rejected');
  }
});

test('L1 rejects invalid clocks and a touch after the request', () => {
  for (const touchedAt of [NaN, Infinity, 1200]) {
    const send = trial(30000);
    send(100, post);
    assert.equal(send(300, { ...contact, touchedAt }), 'rejected');
  }
  for (const at of [-1, NaN]) assert.equal(trial(15000)(at, contact), 'rejected');
});

test('L1 stops waiting without a station report', () => {
  const send = trial(15000);
  assert.deepEqual([0, 14999, 15000].map(at => send(at, post)), ['waiting', 'waiting', 'rejected']);
  assert.equal(send(15001, contact), 'rejected');
});

test('L1 retains a touch through rereads and a brief interruption without extending it', () => {
  for (const ttl of [15000, 30000] as const) {
    for (const delay of [ttl - 1, ttl]) {
      const send = trial(ttl);
      assert.equal(send(0, contact), 'waiting');
      assert.equal(send(300, { ...first, kind: 'interruption' }), 'ignored');
      assert.equal(send(350, { ...first, kind: 'reread' }), 'ignored');
      assert.equal(send(500, contact), 'waiting');
      assert.equal(send(delay, post), delay === ttl ? 'rejected' : 'activated');
    }
  }
});

test('L1 refuses conflicting contact times for one digest', () => {
  const send = trial(15000);
  send(0, contact);
  assert.equal(send(500, { ...contact, touchedAt: 1500 }), 'rejected');
  assert.equal(send(15000, post), 'rejected');
});

test('L1 keeps successive visitors separate when the first notification opens last', () => {
  const send = trial(30000);
  send(0, contact);
  send(1000, { ...contact, ...second, touchedAt: 2000 });
  assert.equal(send(1100, { ...post, ...second }), 'activated');
  assert.equal(send(20000, post), 'activated');
  assert.equal(send(20001, { ...post, ...second }), 'rejected');
});

test('L1 leaves GET, preview, prerender and login return inert', () => {
  for (const kind of ['GET', 'preview', 'prerender', 'login-return'] as const) {
    const send = trial(15000);
    assert.equal(send(100, { ...first, kind }), 'ignored');
    assert.equal(send(200, contact), 'waiting');
    assert.equal(send(300, { ...first, kind }), 'ignored');
    assert.equal(send(400, post), 'activated');
  }
});

test('L1 rejects missing registration, gym or digest evidence in either order', () => {
  for (const change of invalid) {
    for (const input of [contact, post]) assert.equal(trial(15000)(100, { ...input, ...change }), 'rejected');
  }
});

test('L1 rejects clock reversal, future evidence and contact after a pending POST', () => {
  const early = trial(15000), late = trial(15000);
  early(500, post);
  late(100, post);
  assert.deepEqual([early(200, contact), late(500, { ...contact, touchedAt: 1200 }),
    trial(15000)(-1, contact), trial(15000)(NaN, contact)], Array(4).fill('rejected'));
});

test('L1 keeps the original expiry per visitor across duplicate reports', () => {
  const send = trial(15000);
  send(0, contact);
  send(500, contact);
  send(1000, { ...contact, ...second, touchedAt: 2000 });
  assert.deepEqual([send(15000, post), send(15001, { ...post, ...second })], ['rejected', 'activated']);
});

test('L1 treats automatic navigation and radio noise as inert even before a touch', () => {
  const kinds = ['GET', 'preview', 'prerender', 'login-return', 'interruption', 'reread'] as const;
  assert.deepEqual(kinds.map(kind => trial(15000)(0, { ...first, kind })), Array(6).fill('ignored'));
});

test('L1 rejects expired contact on arrival and never reopens its digest', () => {
  for (const ttl of [15000, 30000] as const) {
    const send = trial(ttl);
    assert.equal(send(ttl, contact), 'rejected');
    assert.equal(send(ttl + 1, { ...contact, touchedAt: 1000 + ttl }), 'rejected');
    assert.equal(send(ttl + 2, post), 'rejected');
  }
});

function checkConflict(initial: 'confirmed' | 'overlap' | 'unconfirmed', later: 'confirmed' | 'overlap') {
  const send = trial(15000);
  assert.equal(send(0, { ...contact, evidence: initial }), initial === 'confirmed' ? 'waiting' : 'rejected');
  assert.equal(send(10, { ...contact, ...second, evidence: later }), 'rejected');
  assert.deepEqual([send(20, post), send(30, { ...post, ...second })], ['rejected', 'rejected']);
}
test('L1 never binds the same station touch to two digests', () => checkConflict('confirmed', 'confirmed'));
test('L1 rejects a second digest after overlap or unconfirmed evidence', () => {
  checkConflict('overlap', 'confirmed');
  checkConflict('unconfirmed', 'confirmed');
});
test('L1 closes both addresses on conflicting evidence for the same touch', () => checkConflict('confirmed', 'overlap'));

test('L1 separates simultaneous touches at different stations', () => {
  const send = trial(15000);
  const desk = { ...second, station: 'desk' };
  assert.deepEqual([contact, { ...contact, ...desk }, post, { ...post, ...desk }].map(input => send(0, input)),
    ['waiting', 'waiting', 'activated', 'activated']);
});

test('L1 blocks reuse of a late touch after anonymous rejection', () => {
  const send = trial(15000);
  send(10, { ...post, session: 'anonymous' });
  assert.equal(send(20, contact), 'rejected');
  assert.equal(send(30, { ...contact, ...second }), 'rejected');
  assert.equal(send(40, { ...post, ...second }), 'rejected');
});
