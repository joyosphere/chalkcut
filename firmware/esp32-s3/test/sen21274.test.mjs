import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createTag, encodeTrial } from '../sen21274.mjs';

// Independent Type 5 image through the terminator, including the ASCII suffix.
const first = Uint8Array.of(
  0xe2, 0x43, 0x00, 0x01, 0x00, 0x00, 0x03, 0xff,
  0x03, 0x12, 0xd1, 0x01, 0x0e, 0x55, 0x04,
  0x74, 0x61, 0x70, 0x2e, 0x69, 0x6e, 0x76, 0x61, 0x6c, 0x69, 0x64, 0x2f, 0x61, 0xfe,
);
const prefix = 'https:' + '//tap.invalid/';

test('encodes the exact Type 5 HTTPS image', () => {
  assert.deepEqual(encodeTrial('a'), first);
});

test('reads the same bytes twice without changing the address', () => {
  const { station, phone } = createTag();
  station.write(first);
  for (let i = 0; i < 2; i++) {
    assert.ok(phone.read() === prefix + 'a');
    assert.deepEqual(phone.bytes(), first);
  }
});

test('delivers a different payload after the second station write', () => {
  const { station, phone } = createTag();
  station.write(encodeTrial('second'));
  const before = phone.read();
  station.write(encodeTrial('a'));
  const after = phone.read();
  assert.ok(before !== after && before === prefix + 'second' && after === prefix + 'a');
});

test('rejects an RF write and preserves the stored bytes', () => {
  const { station, phone } = createTag();
  station.write(first);
  assert.equal(phone.write(encodeTrial('b')), false);
  assert.deepEqual(phone.bytes(), first);
});

test('runs two offline taps and prints only redacted results', () => {
  const demo = import.meta.dirname + '/../sen21274.mjs';
  const result = spawnSync(process.execPath, ['--permission', demo], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.ok(result.stderr === '' && result.stdout === 'tap 1: HTTPS, repeat unchanged\ntap 2: HTTPS, address changed\n');
});

test('keeps station and RF buffers separate from tag memory', () => {
  const { station, phone } = createTag();
  const input = Buffer.from(first);
  station.write(input);
  input.fill(0);
  assert.deepEqual(phone.bytes(), first);
  phone.bytes().fill(0);
  assert.deepEqual(phone.bytes(), first);
});

test('never reads a blank tag or a partial replacement', () => {
  const { station, phone } = createTag();
  const next = encodeTrial('b');
  for (let cut = 0; cut < next.length; cut++) {
    station.write(first);
    station.write(next.slice(0, cut));
    assert.ok(phone.read() === null, 'cut at ' + cut);
  }
  assert.ok(createTag().phone.read() === null);
  station.write(next);
  assert.ok(phone.read() === prefix + 'b');
});

function reject(image) {
  const { station, phone } = createTag();
  station.write(first);
  station.write(image);
  assert.ok(phone.read() === null);
}

test('rejects a corrupt TLV length and trailing bytes', () => {
  for (const length of [0, 17, 19, 255]) reject(first.with(9, length));
  reject(Uint8Array.of(...first, 0xfe));
  // Both lengths still agree with each other after a missing body byte.
  const longer = encodeTrial('ab');
  reject(Uint8Array.of(...longer.slice(0, -2), 0xfe));
});

test('rejects a mismatched NDEF payload length', () => {
  for (const length of [0, 13, 15, 255]) reject(first.with(12, length));
});

test('rejects changes to the CC, TLV type, URI header or terminator', () => {
  for (const offset of [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 13, 14, 28]) {
    reject(first.with(offset, first[offset] ^ 1));
  }
});

test('rejects non-trial bytes, including non-ASCII aliases', () => {
  reject(first.with(15, 0x78));
  reject(first.with(27, 0x3f));
  reject(first.with(27, 0xe1));
  reject(null);
});

test('encodes only synthetic IDs within the short TLV limit', () => {
  for (const id of ['', null, 1, 'x/y', 'a\n', '가', 'x'.repeat(238)]) {
    assert.throws(() => encodeTrial(id), RangeError);
  }
  const { station, phone } = createTag();
  const longest = 'x'.repeat(237);
  station.write(encodeTrial(longest));
  assert.equal(phone.bytes()[9], 254);
  assert.ok(phone.read() === prefix + longest);
});

test('does not interpret the extended TLV marker as a short length', () => {
  const bytes = encodeTrial('x'.repeat(237));
  reject(Uint8Array.of(...bytes.slice(0, -1), 0x78, 0xfe).with(9, 255).with(12, 251));
});

test('mutating a phone snapshot cannot bypass RF write rejection', () => {
  const { station, phone } = createTag();
  station.write(first.slice());
  phone.bytes()[27] = 0x62;
  assert.ok(phone.read() === prefix + 'a');
});
