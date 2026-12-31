import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUIDv7 } from 'node:crypto';
import { existsSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { generateMarkers } from '../marker-list.mjs';

const firmware = resolve(import.meta.dirname, '..');
const first = '0110'.repeat(9), last = '001'.repeat(12), other = '011'.repeat(12);

function generate(t, content, paths = ['list', 'markers.h']) {
  const { path: cwd, remove } = mkdtempDisposableSync(join(tmpdir(), 'markers-'));
  t.after(remove);
  if (content !== undefined) writeFileSync(join(cwd, 'list'), content);
  const result = spawnSync(process.execPath, [join(firmware, 'marker-list.mjs'), ...paths], { cwd, encoding: 'utf8' });
  return { ...result, cwd, header: join(cwd, 'markers.h') };
}

for (const [name, content, reason, paths] of [
  ['missing paths', undefined, /paths/, []],
  ['missing output', first, /paths/, ['list']],
  ['missing file', undefined, /read/],
  ['unreadable input', undefined, /read/, ['.', 'markers.h']],
  ['unwritable output', first, /write/, ['list', '.']],
  ['existing output', first, /write/, ['list', 'list']],
  ['empty list', '', /line 1.*empty/],
  ['35 characters', first + '\n' + last.slice(1), /line 2.*36/],
  ['37 characters', first + '0', /line 1.*36/],
  ['nonbinary', first.slice(1) + '2', /line 1.*36/],
  ['space', first + ' ', /line 1.*36/],
  ['bare CR', first + '\r', /line 1.*36/],
  ['blank line', first + '\n\n' + last, /line 2.*36/],
  ['extra newline', first + '\r\n\r\n', /line 2.*36/],
  ['duplicate', first + '\r\n' + last + '\n' + first, /line 3.*duplicate/],
]) {
  test(name, t => {
    const result = generate(t, content, paths);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^Usage: node marker-list\.mjs <list> <header>[^\n]+\n$/);
    assert.match(result.stderr, reason);
    assert.equal(existsSync(result.header), false);
    if (content !== undefined) assert.equal(readFileSync(join(result.cwd, 'list'), 'utf8'), content);
  });
}

for (const ending of ['', '\n', '\r\n']) {
  test('ordered list ending ' + JSON.stringify(ending), t => {
    const result = generate(t, first + '\r\n' + last + ending);
    assert.equal(result.status, 0, result.stderr);
    const rows = readFileSync(result.header, 'utf8').matchAll(/"trial-6x6", "([01]+)"/g);
    assert.deepEqual(Array.from(rows, row => row[1]), [first, last]);
    assert.deepEqual(generateMarkers(join(result.cwd, 'list'), join(result.cwd, 'direct.h')), [first, last]);
  });
}

const host = `
#include <stdio.h>
#include <string.h>
#include "markers.h"
int main(int argc, char **argv) {
    StationJob job;
    StationClaim claim = {0};
    if (argc != 2 || strlen(argv[1]) > sizeof claim.bytes) return 1;
    claim.length = strlen(argv[1]);
    memcpy(claim.bytes, argv[1], claim.length);
    puts(station_job_decode(TRIAL_BODY, &claim, station_markers, station_marker_count, &job) ? "yes" : "no");
}`;

for (const mode of ['plain', 'sanitized']) {
  const flags = mode === 'plain' ? [] : ['-fsanitize=address,undefined', '-fno-sanitize-recover=all'];
  for (const [name, markerBits, expected] of [['listed', last, 'yes'], ['unlisted', other, 'no']]) {
    test(mode + ' ' + name, t => {
      const { cwd, status, stderr } = generate(t, first + '\n' + last);
      assert.equal(status, 0, stderr);
      execFileSync('cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', ...flags, '-I' + join(firmware, 'main'),
        '-I.', join(firmware, 'main/station_job.c'), '-x', 'c', '-', '-o', 'host'], { cwd, input: host });
      const claim = JSON.stringify({ jobId: randomUUIDv7(), markerBits, dictionaryVersion: 'trial-6x6' });
      assert.equal(execFileSync('./host', [claim], { cwd, encoding: 'utf8' }).trim(), expected);
    });
  }
}
