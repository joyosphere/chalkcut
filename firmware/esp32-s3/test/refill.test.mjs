import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const out = mkdtempSync(join(process.env.TRIAL_DIR, 'refill-'));
const response76 = ['TRIAL_MM=76', 'JOB_RESPONSE=ON'];
for (const [name, args, selection = 'ON'] of [
  ['default', ['TRIAL_MM=76']],
  ['video', ['TRIAL_MM=76', 'VIDEO_SYNC=ON']],
  ['72 mm', ['TRIAL_MM=72', 'JOB_RESPONSE=ON']],
  ['implicit width', ['JOB_RESPONSE=ON']],
  ['ambiguous response', ['TRIAL_MM=76', 'JOB_RESPONSE=maybe']],
  ['malformed opt-in', response76, 'yes'],
  ['empty opt-in', response76, ''],
  ['both jobs', [...response76, 'PAPER_REFILL=ON']],
]) {
  const selections = [['second refill', 'PAPER_REFILL_NEXT']];
  if (name !== 'both jobs') selections.push(['refill', 'PAPER_REFILL']);
  for (const [trial, option] of selections) {
    test(trial + ' build rejects ' + name, () => {
      const dir = join(out, option + '-' + name.replaceAll(' ', '-'));
      const flags = [option + '=' + selection, ...args].map(value => '-D' + value);
      const result = spawnSync('cmake', ['-S', root, '-B', dir, '-G', 'Ninja', '-DSDKCONFIG=' + join(dir, 'sdkconfig'), ...flags],
        { encoding: 'utf8' });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, new RegExp(option + ' requires'));
      assert.ok(!existsSync(join(dir, 'label.h')));
    });
  }
}
