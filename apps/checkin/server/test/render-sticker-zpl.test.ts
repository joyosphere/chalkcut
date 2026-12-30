import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { renderStickerZpl } from '../src/render-sticker-zpl.js';

const qrCode = '0123456789abcdef'.repeat(2);

function graphicHex(zpl: string) {
  return zpl.match(/\^GFA,\d+,\d+,\d+,([0-9A-F]+)\^FS/)?.[1] ?? '';
}

test('all 50 bitmaps match OpenCV in marker ID order', () => {
  // OpenCV 5.1.0 DICT_4X4_50: SHA-256 of the concatenated bytes for ids 0..49:
  // np.packbits(cv.aruco.generateImageMarker(family, id, 336) == 0).tobytes()
  const hash = createHash('sha256');
  for (let markerId = 0; markerId < 50; markerId++) {
    hash.update(graphicHex(renderStickerZpl({ markerId, qrCode })), 'hex');
  }
  assert.equal(hash.digest('hex'), 'bacff200df445c1b9af78bab84254125dd963de353dd591b01542263d7205922');
});

for (const [markerId, firstInnerRow] of [[0, 'F0F00F'], [49, 'FF0F0F']] as const) {
  test(`marker ${markerId} has a black border and black bits set`, () => {
    const hex = graphicHex(renderStickerZpl({ markerId, qrCode }));
    const row = 42 * 2;
    // Sample the start of each 56-dot cell in the first row inside the border.
    assert.equal(Array.from({ length: 6 }, (_, x) => hex[row * 56 + x * 14]).join(''), firstInnerRow);
    assert.ok(hex.startsWith('FF'.repeat(42 * 56)) && hex.endsWith('FF'.repeat(42 * 56)));
  });
}

test('each uncompressed graphic declares 14112 bytes and 42 per row', () => {
  for (let markerId = 0; markerId < 50; markerId++) {
    const zpl = renderStickerZpl({ markerId, qrCode });
    assert.match(zpl, /\^GFA,14112,14112,42,/);
  }
});

test('each bitmap contains exactly 336 rows of hex byte pairs', () => {
  for (let markerId = 0; markerId < 50; markerId++) {
    const zpl = renderStickerZpl({ markerId, qrCode });
    assert.equal(graphicHex(zpl).length, 2 * 42 * 336);
  }
});

test('the marker and QR keep separate quiet zones on all sides', () => {
  const zpl = renderStickerZpl({ markerId: 23, qrCode });
  const [, x, y] = zpl.match(/\^FO(\d+),(\d+)\^GF/)?.map(Number) ?? [];
  const [, qx, qy, scale] = zpl.match(/\^FO(\d+),(\d+)\^BQN,2,(\d+)/)?.map(Number) ?? [];
  // 32 ASCII bytes at level M fit version 3 (29 modules), even without numeric compression.
  const qrSide = 29 * scale;
  const quiet = 4 * scale;
  assert.ok(x >= 56 && y >= 56 && y + 336 + 56 <= 480);
  assert.ok(x + 336 + 56 <= qx - quiet);
  assert.ok(qy >= quiet && qx + qrSide + quiet <= 800 && qy + qrSide + quiet <= 480);
});

test('the right QR uses Model 2 and carries only the exact scan code', () => {
  for (const code of [qrCode, '0'.repeat(32), 'f'.repeat(32)]) {
    const zpl = renderStickerZpl({ markerId: 12, qrCode: code });
    assert.equal(zpl.match(/\^FO504,112\^BQN,2,8\^FDMA,([^^]+)\^FS/)?.[1], code);
  }
});

test('one 800 by 480 label contains only the two fields and no quantity or save commands', () => {
  for (let markerId = 0; markerId < 50; markerId++) {
    const label = { markerId, qrCode, requestId: 'not-for-print', gym: 'test-gym', member: 'test-member' };
    const zpl = renderStickerZpl(label);
    assert.equal(zpl.replace(/,[0-9A-F]+\^FS/, ',<bitmap>^FS'),
      '^XA^PW800^LL480^FO56,72^GFA,14112,14112,42,<bitmap>^FS' +
      `^FO504,112^BQN,2,8^FDMA,${qrCode}^FS^XZ`);
  }
});

for (const [reason, markerId] of Object.entries({
  negative: -1, fractional: 1.5, 'out of range': 50, NaN, infinity: Infinity,
  string: '0', array: [0], boolean: false, null: null, missing: undefined,
})) {
  test(`rejects marker: ${reason}`, () => {
    assert.throws(() => renderStickerZpl({ markerId: markerId as number, qrCode }),
      { name: 'RangeError', message: 'Invalid marker ID' });
  });
}

for (const [reason, code] of Object.entries({
  short: qrCode.slice(1), long: `${qrCode}0`, uppercase: qrCode.toUpperCase(), 'non-hex': 'g'.repeat(32),
  'leading space': ` ${qrCode}`, 'trailing space': `${qrCode} `, 'leading newline': `\n${qrCode}`,
  'trailing newline': `${qrCode}\n`, 'trailing CRLF': `${qrCode}\r\n`, 'embedded newline': 'a\n'.padEnd(32, 'a'),
  'ZPL command': '^FS^PQ9^XZ^XA'.padEnd(32, 'a'), 'control command': '~JA'.padEnd(32, 'a'),
  'appended command': `${qrCode}^FS^PQ2`, array: [qrCode], object: { toString: () => qrCode },
  number: 1, null: null, missing: undefined,
})) {
  test(`rejects QR: ${reason}`, () => {
    assert.throws(() => renderStickerZpl({ markerId: 0, qrCode: code as string }),
      { name: 'TypeError', message: 'Invalid QR code' });
  });
}
