import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { renderTrialLabelZpl } from '../src/render-trial-label-zpl.js';

const short = 'climber@example.com';

test('T15: both square labels keep the wordmark and a single centred sample marker', () => {
  for (const [markerMm, side, x, y] of [[72, 576, 112, 100], [76, 608, 96, 84]] as const) {
    const zpl = renderTrialLabelZpl({ markerMm, syntheticEmail: short });
    assert.equal(zpl.slice(0, 15), '^XA^PW800^LL800');
    const images = [...zpl.matchAll(/\^FO(\d+),(\d+)\^GFA,(\d+),(\d+),(\d+),([0-9A-F:]+)\^FS/g)];
    assert.equal(images.length, 2);
    const [logo, marker] = images;
    assert.deepEqual(logo.slice(1, 6).map(Number), [244, 20, 1248, 1248, 39]);
    assert.equal(createHash('sha256').update(logo[6], 'hex').digest('hex'),
      '713e219139b2a31cdeba7da8f4793058ea7ea2574d799ca175cbaa334c2c861d');
    const bytes = side * side / 8;
    assert.deepEqual(marker.slice(1, 6).map(Number), [x, y, bytes, bytes, side / 8]);
    // Black cells read independently from the S01 specimen, including its border.
    const masks = [0xff, 0xe5, 0xb1, 0x97, 0xeb, 0xc5, 0xaf, 0xff];
    const rows = [...marker[6].matchAll(/([A-F0-9]+)(:*)/g)];
    assert.equal(rows.length, 8);
    for (const [index, [, hex, repeats]] of rows.entries()) {
      assert.equal(repeats.length + 1, side / 8);
      assert.equal(hex.length * 4, side);
      for (let dot = 0; dot < side; dot++) {
        const black = masks[index] & (128 >> Math.floor(dot / (side / 8)));
        assert.equal(hex[Math.floor(dot / 4)], black ? 'F' : '0');
      }
    }
  }
});

const long = 'a'.repeat(64) + '@' + 'b'.repeat(62) + '.example.com';

function checkEmail(zpl: string, expected: string) {
  const lines = [...zpl.matchAll(/\^FO(\d+),(\d+)\^A([AD])N,18,(\d+)(\^FH_)?\^FD([^^]*)\^FS/g)];
  assert.ok(lines.length > 0 && lines.length <= 3);
  let address = '';
  let bottom = 692;
  for (const [, x, y, font, width, escaped, data] of lines) {
    const line = escaped ? data.replace(/_([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))) : data;
    const pitch = font === 'D' ? 12 : 6;
    assert.equal(Number(width), font === 'D' ? 10 : 5);
    assert.equal(2 * Number(x) + line.length * pitch, 800);
    assert.ok(Number(x) >= 40 && Number(y) >= bottom + 3);
    assert.ok(Number(y) >= 724 && Number(y) + 18 <= 784);
    address += line;
    bottom = Number(y) + 18;
  }
  assert.ok(address === expected, 'the complete address must survive printing');
}

test('T15: short and 139-character addresses fit below either marker without shortening', () => {
  assert.equal(long.length, 139);
  for (const markerMm of [72, 76] as const) {
    for (const syntheticEmail of [long, short]) {
      checkEmail(renderTrialLabelZpl({ markerMm, syntheticEmail }), syntheticEmail);
    }
  }
});

const longest = 'l'.repeat(64) + '@' + ('m'.repeat(63) + '.').repeat(2) + 'n'.repeat(49) + '.example.com';

test('T15: the 254-character verification limit still fits inside the same margins', () => {
  assert.equal(longest.length, 254);
  checkEmail(renderTrialLabelZpl({ markerMm: 76, syntheticEmail: longest }), longest);
});

const special = "A^FS^PQ9^XZ^XA~JA_5E+!#$%&'*/=?`{|}-@example.com";

test('T15: punctuation and injected ZPL remain literal email data', () => {
  const zpl = renderTrialLabelZpl({ markerMm: 72, syntheticEmail: special });
  assert.ok(!zpl.includes('^PQ9') && !zpl.includes('~JA'));
  assert.equal(zpl.match(/\^FH_\^FD(?:_[0-9A-F]{2})+\^FS/g)?.length, 1);
  checkEmail(zpl, special);
});

test('T15: one format requests one copy, without extra fields or printer setup', () => {
  for (const markerMm of [72, 76] as const) {
    for (const syntheticEmail of [short, special, long, longest]) {
      const zpl = renderTrialLabelZpl({ markerMm, syntheticEmail });
      const commands = zpl.replace(/\^FO\d+,\d+\^GFA,\d+,\d+,\d+,[0-9A-F:]+\^FS/g, 'G')
        .replace(/\^FO\d+,\d+\^A[DA]N,18,\d+\^FH_\^FD(?:_[0-9A-F]{2})+\^FS/g, 'E');
      assert.match(commands, /^\^XA\^PW800\^LL800GGE{1,3}\^PQ1\^XZ$/);
    }
  }
});

test('T15: unrecognised marker sizes cannot generate a format', () => {
  assert.throws(() => renderTrialLabelZpl({ markerMm: 74 as 72, syntheticEmail: short }),
    { name: 'RangeError', message: 'Unsupported trial marker size' });
});

test('T15: reject unusable or non-trial addresses without disclosing the input', () => {
  for (const syntheticEmail of [
    '', longest.replace('.example', 'n.example'), 'x@unapproved.test', 'x@example.com.test',
    'x@y@example.com', 'a..b@example.com', 'a'.repeat(65) + '@example.com',
    'x\r\n~JA@example.com', 'x\0@example.com', '가@example.com', 'x@example.com\n',
  ]) {
    assert.throws(() => renderTrialLabelZpl({ markerMm: 72, syntheticEmail }),
      { name: 'TypeError', message: 'Invalid synthetic email' });
  }
});
