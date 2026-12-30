import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

function fields(dir) {
  const header = readFileSync(`${process.env.TRIAL_DIR}/${dir}/label.h`, 'utf8');
  return ['JOB', 'ATTEMPT', 'LABEL'].map(name => JSON.parse(header.match(new RegExp(`^#define ${name} (.+)$`, 'm'))[1]));
}

for (const [mm, original, expected] of [
  [72, '01a2b266-c575-79ad-a511-2f3f6e4f6a32', '01a2b378-bb03-7ec1-9a89-9f9915c63bda'],
  [76, '01a2b266-c575-7ca2-b33b-694c36f7b05b', '01a2b378-bb04-7072-91df-cfcf6d1aa32c'],
]) {
  const [id, key, label] = fields('v' + mm);
  test(`${mm} mm keeps both jobs and attempt keys stable`, () => {
    assert.deepEqual(fields(mm).slice(0, 2), [original, 'attempt' + mm]);
    assert.deepEqual([id, key], [expected, 'verify' + mm]);
    assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  });
  test(`${mm} mm requests the first printed field once`, () => {
    const field = `^FO184,724^ADN,18,10^FN1^FS^FN1^FD${id}^FS^FH_^HV1,36,JOB[,]_0D_0A,L^FS`;
    assert.ok(label.includes(field));
    assert.deepEqual(label.match(/\^(?:HV|PQ|JZ)/g), ['^HV', '^PQ']);
    assert.ok(label.endsWith('^PQ1^XZ'));
  });
}
