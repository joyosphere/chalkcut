import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { renderTrialLabelZpl } from '../../../apps/checkin/server/src/render-trial-label-zpl.ts';

const jobs = [72, 76].map(markerMm => {
  const file = readFileSync(`${process.env.TRIAL_DIR}/${markerMm}/label.h`, 'utf8');
  const field = name => JSON.parse(file.match(new RegExp(`^#define ${name} (.+)$`, 'm'))[1]);
  return { markerMm, id: field('JOB'), key: field('ATTEMPT'), zpl: field('LABEL') };
});

test('distinct UUIDv7 jobs and attempt keys preserve E1', () => {
  const ids = new Set(['01a2a750-7b88-7483-8d57-ace17abaea4a']);
  const keys = new Set(['attempt']);
  for (const { id, key } of jobs) {
    assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert.ok(!ids.has(id) && !keys.has(key));
    ids.add(id);
    keys.add(key);
  }
});

for (const { markerMm, zpl } of jobs) {
  test(`T15: ${markerMm} mm matches all server bytes for 139 characters with punctuation`, () => {
    const syntheticEmail = ('trial' + markerMm + '+^_~!#$%&').padEnd(64, 'a') + '@' + 'b'.repeat(62) + '.example.com';
    assert.equal(syntheticEmail.length, 139);
    assert.ok(zpl === renderTrialLabelZpl({ markerMm, syntheticEmail }));
  });
}
