import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { renderTrialLabelZpl } from '../../../../apps/checkin/server/src/render-trial-label-zpl.ts';

const size = 1847;
const sample = '110010' + '011000' + '001011' + '110101' + '100010' + '010111';
const first = '100000' + '000010' + '100011' + '011001' + '111000' + '001001';
const second = '010100' + '101101' + '011010' + '001100' + '100001' + '111110';

function run(input, capacity = size, mode = 'normal') {
  const result = spawnSync(process.env.RASTER_HOST, [mode, String(capacity)], { input, encoding: 'latin1' });
  assert.equal(result.status, 0, result.stderr);
  const newline = result.stdout.indexOf('\n');
  return { written: Number(result.stdout.slice(0, newline)), storage: result.stdout.slice(newline + 1) };
}

function decode(field) {
  const body = /^\^FO96,84\^GFA,46208,46208,76,([0-9A-F:]+)\^FS$/.exec(field)?.[1];
  assert.ok(body, 'expected only the 76 mm marker field');
  const pixels = [];
  for (let i = 0; i < body.length;) {
    if (body[i] === ':') {
      assert.ok(pixels.length);
      pixels.push(pixels.at(-1));
      i++;
    } else {
      const row = Buffer.from(body.slice(i, i + 152), 'hex');
      assert.equal(row.length, 76);
      pixels.push(Array.from(row, byte => byte.toString(2).padStart(8, '0')).join(''));
      i += 152;
    }
  }
  assert.equal(pixels.length, 608);
  return pixels;
}

function render(bits, capacity, mode) {
  const { written, storage } = run(bits, capacity, mode);
  assert.equal(written, size);
  assert.equal(storage[0], '#');
  assert.equal(storage.slice(size + 1), '###');
  return decode(storage.slice(1, size + 1));
}

test('matches every pixel of the 76 mm trial at exact capacity', () => {
  const label = renderTrialLabelZpl({ markerMm: 76, syntheticEmail: 'trial@example.com' });
  const marker = label.match(/\^FO96,84\^GFA,[^^]+\^FS/)[0];
  assert.deepEqual(render(sample), decode(marker));
});

for (const [name, bits] of [['first', first], ['second', second]]) {
  test(name + ' asymmetric pattern keeps row order and a black frame', () => {
    const pixels = render(bits, size + 3);
    for (let y = 0; y < 608; y++) {
      const row = Math.floor(y / 76) - 1;
      const cells = row < 0 || row > 5 ? '11111111' : '1' + bits.slice(row * 6, row * 6 + 6) + '1';
      assert.equal(pixels[y], Array.from(cells, bit => bit.repeat(76)).join(''));
    }
  });
}

// The issuance ledger writes black as 0 (packages/db/README.md), the opposite of this function.
const invert = bits => bits.replace(/[01]/g, bit => (bit === '0' ? '1' : '0'));

function ledgerPixels(ledger) {
  return Array.from({ length: 608 }, (_, y) => {
    const row = Math.floor(y / 76) - 1;
    let line = '';
    for (let column = -1; column < 7; column++) {
      const inner = row >= 0 && row < 6 && column >= 0 && column < 6;
      line += (inner && ledger[row * 6 + column] === '1' ? '0' : '1').repeat(76);
    }
    return line;
  });
}

for (const [name, ledger] of [['first', first], ['second', second]]) {
  test(name + ' ledger pattern prints its zero cells black only after one inversion', () => {
    assert.deepEqual(render(invert(ledger)), ledgerPixels(ledger));
    // Unconverted ledger bits pass validation and print the complement inside the frame.
    assert.deepEqual(render(ledger), ledgerPixels(invert(ledger)));
  });
}

test('overlapping input is read before the first write', () => {
  assert.deepEqual(render(first, size, 'overlap'), render(first));
});

function rejected(input, capacity, mode) {
  const { written, storage } = run(input, capacity, mode);
  assert.equal(storage, '#'.repeat(size + 4), 'failure must leave all bytes untouched');
  assert.equal(written, 0);
}

test('null input or output rejects the request without writing', () => {
  for (const mode of ['no-input', 'no-output']) rejected(first, size, mode);
});

test('rejects empty, short and long grids without writing', () => {
  for (const input of ['', first.slice(1), first + '1']) rejected(input, size);
});

test('rejects nonbinary cells anywhere without writing', () => {
  for (let i = 35; i >= 0; i--) {
    for (const bad of ['2', '\0', '^']) rejected(first.slice(0, i) + bad + first.slice(i + 1), size);
  }
});

test('rejects insufficient capacity without writing a partial field', () => {
  for (const capacity of [size - 1, 0]) rejected(first, capacity);
});
