import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const dir = process.env.LABEL_DIR;
const ids = ['01a2c728-8dee-7245-91bf-fc36af63c719', '01a2c728-8dee-7666-9ce5-429a9392be9e'];
// Ledger bits and independently specified black (F) and white (0) renderer cells.
const patterns = [
  ['001101100111110100001010011101101000', 'FFF00F0F F0FF000F F00F0FFF FFF0F0FF FF000F0F F0F0FFFF'],
  ['100000000010100011011001111000001001', 'F0FFFFFF FFFFF0FF F0FFF00F FF00FF0F F000FFFF FFF0FF0F'],
  ['010100101101011010001100100001111110', 'FF0F0FFF F0F00F0F FF00F0FF FFF00FFF F0FFFF0F F00000FF'],
];
const run = (id, bits, mode) => execFileSync(join(dir, 'host'), [id, bits, mode]);

// Vary only the fixtures and import location in private copies of the response app and renderer.
function expected(id, rows) {
  const renderer = readFileSync('../../apps/checkin/server/src/render-trial-label-zpl.ts', 'utf8');
  const sample = ['FFFFFFFF', ...rows.split(' '), 'FFFFFFFF'];
  writeFileSync(join(dir, 'renderer.ts'), renderer.replace(/const sample = \[[^\]]+\]/, 'const sample = ' + JSON.stringify(sample)));
  const app = readFileSync('label.mjs', 'utf8')
    .replace('../../apps/checkin/server/src/render-trial-label-zpl.ts', './renderer.ts')
    .replace('01a2b378-bb04-7072-91df-cfcf6d1aa32c', id);
  const script = join(dir, 'response.mjs'), header = join(dir, 'expected.h');
  writeFileSync(script, app);
  execFileSync(process.execPath, [script, '76', header, 'chalkcut_e2v']);
  return JSON.parse(readFileSync(header, 'utf8').match(/^#define LABEL (.+)$/m)[1]);
}

for (const [i, id] of ids.entries()) {
  for (const [j, [bits, rows]] of patterns.entries()) {
    test(`renderer ${i + 1}/${j + 1}`, () => {
      const result = run(id, bits, 'valid');
      const bytes = result.subarray(result.indexOf(10) + 1);
      const label = expected(id, rows);
      assert.ok(bytes.equals(Buffer.from('#' + label + '#')), 'label and guards must match');
      assert.equal(result.toString('ascii', 0, result.indexOf(10)), `${label.length} ${label.length} 1 ${id}`);
    });
  }
  test(`reply and address ${i + 1}`, () => {
    const [metadata, label] = run(id, patterns[0][0], 'valid').toString().split('\n');
    assert.equal(metadata.split(' ')[3], id);
    const first = label.match(/\^FN1\^FS\^FN1\^FD([^\^]+)\^FS\^FH_\^HV1,36,JOB\[,]_0D_0A,L\^FS/)[1];
    const second = label.match(/\^FH_\^FD([_0-9A-F]+)\^FS/)[1];
    assert.equal(first, id);
    assert.equal(first + Buffer.from(second.replaceAll('_', ''), 'hex'), id + '@' + 'b'.repeat(23) + '.example.com');
  });
}

const [id] = ids, [[bits]] = patterns;
const claim = memberKey => JSON.stringify({ memberKey, jobId: id, markerBits: bits, dictionaryVersion: 'trial-6x6' });
for (const member of ['member-a', 'member-b']) {
  test('member label ' + member, () => {
    const [metadata, label] = run(id, bits, claim(member)).toString().split('\n');
    assert.notEqual(metadata, 'rejected');
    const length = label.length - 2;
    assert.equal(metadata, `${length} ${length} 1 ${id}`);
    const original = run(id, bits, 'valid').toString().split('\n')[1];
    const prefix = original.slice(0, original.indexOf('^FO184,724'));
    assert.ok(label.startsWith(prefix + '^FO184,724^ADN,18,10^FB1,1^FN1^FS^FN1^FD' + id +
      '^FS^FH_^HV1,36,JOB[,]_0D_0A,L^FS'));
    const hex = label.match(/\^FO256,724\^ADN,18,10\^FH_\^FD([_0-9A-F]+)\^FS\^PQ1\^XZ#$/)[1];
    assert.ok(Buffer.from(hex.replaceAll('_', ''), 'hex').toString() === member + '@example.invalid');
  });
}

test('reject unknown or repeated member keys and missing mandatory fields', () => {
  for (const data of [claim('member-c'), claim('member-a@example.invalid'), claim('^XZ'), claim(''), claim(null),
    claim('member-a').replace('{', '{"memberKey":"member-b",'), claim('member-a').replace(/"markerBits":"[01]+",/, '')]) {
    assert.equal(run(id, bits, data).toString(), 'rejected');
  }
});

for (const [name, uuid = id, marker = bits] of [
  ['unknown-member'],
  ['empty', id, ''], ['35 bits', id, bits.slice(1)], ['37 bits', id, bits + '0'],
  ['nonbinary', id, bits.slice(0, 35) + '2'], ['uppercase', id.toUpperCase()],
  ['wrong version', id.replace('-7', '-4')], ['wrong variant', id.replace('-9', '-c')],
  ['short id', id.slice(1)], ['unterminated id', id + '0'], ['short'], ['no-job'], ['no-buffer'], ['no-payload'],
]) {
  test(name, () => assert.equal(run(uuid, marker, name).toString(), '0 1 1'));
}
