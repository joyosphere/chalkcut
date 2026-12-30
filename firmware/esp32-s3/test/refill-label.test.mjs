import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const out = mkdtempSync(join(process.env.TRIAL_DIR, 'labels-'));
function generate(file, size, ...args) {
  return spawnSync(process.execPath, ['label.mjs', size, file, ...args], { cwd: root, encoding: 'utf8' });
}

// Complete headers from 6ff6845, including the keys, UUIDs and ZPL.
test('legacy jobs stay byte-identical with refill omitted or off', () => {
  for (const [mm, app, digest] of [
    ['72', 'chalkcut_e2p', 'cc26464dcdf00e937d91f36c56b65f04f8dbc6d169182132935c1cabd83ab26d'],
    ['76', 'chalkcut_e2p', '69cdcdb7954b74a2f1d53adfd612e905a6e46187d86c36cad3e4aaedcaef8b57'],
    ['72', 'chalkcut_e2v', 'ae6794013f880edbb4f7bb66b3d6b21cde00351aa6a5c0edc64664e59d6426b3'],
    ['76', 'chalkcut_e2v', 'd8ad5dc33f8948e4d0f8d4219eb2ac3248bba33401c6f38f9bde3f6f3b989ecb'],
  ]) {
    for (const flags of [[], ['OFF'], ['OFF', 'OFF']]) {
      const file = join(out, app + mm + flags.length);
      assert.equal(generate(file, mm, app, ...flags).status, 0);
      assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), digest);
    }
  }
});

for (const args of [
  ['72', 'chalkcut_e2v', 'ON'], ['76', 'chalkcut_e2p', 'ON'], ['76', 'chalkcut_e2l', 'ON'],
  ['76', 'ON'], ['76', 'chalkcut_e2v', 'yes'], ['76', 'chalkcut_e2v', 'ON', 'ON'],
  ['72', 'chalkcut_e2v', 'OFF', 'ON'], ['76', 'chalkcut_e2p', 'OFF', 'ON'],
  ['76', 'chalkcut_e2l', 'OFF', 'ON'], ['76', 'chalkcut_e2v', 'OFF', 'yes'],
  ['76', 'chalkcut_e2v', 'OFF', ''], ['76', 'chalkcut_e2v', 'OFF', 'ON', 'ON'],
]) {
  test('generator rejects ' + args.join(' '), () => {
    const file = join(out, 'invalid-' + args.join('-'));
    const result = generate(file, ...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /RangeError/);
    assert.ok(!existsSync(file));
  });
}

const job = '01a2b5e0-d551-743e-8a43-ce951d67e656';
const old76 = '01a2b378-bb04-7072-91df-cfcf6d1aa32c';

test('refill replaces only the 76 mm response UUID and attempt key', () => {
  const old = join(out, 'old.h');
  const file = join(out, 'refill.h');
  assert.equal(generate(old, '76', 'chalkcut_e2v').status, 0);
  assert.equal(generate(file, '76', 'chalkcut_e2v', 'ON').status, 0);
  const header = readFileSync(file, 'utf8');
  assert.equal(header.split('\n')[0], '#define JOB "' + job + '"');
  assert.match(header, /^#define JOB "[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}"$/m);
  assert.equal(header, readFileSync(old, 'utf8').replaceAll(old76, job).replace('verify76', 'refill76'));
});

const old72 = '01a2b378-bb03-7ec1-9a89-9f9915c63bda';
function build(dir, mm, ...selection) {
  assert.equal(generate(join(dir, 'label.h'), mm, 'chalkcut_e2v', ...selection).status, 0);
  const binary = join(dir, 'boot');
  const result = spawnSync('cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-DJOB_RESPONSE',
    '-Imain', '-Itest', '-I' + dir, 'main/trial.c', 'test/refill.c', '-o', binary], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return (id, reply = old76) => {
    const run = spawnSync(binary, [id, 'JOB[' + reply + ']\r\n'], { cwd: dir, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
}

test('refill denies spent job IDs before touching storage', () => {
  const dir = mkdtempSync(join(out, 'stale-'));
  const boot = build(dir, '76', 'ON');
  for (const id of [old72, old76]) assert.equal(boot(id, old72), 'denied 0 none');
  assert.ok(!existsSync(join(dir, 'refill76')));
});

test('refill preserves spent keys, rejects a fragmented stale reply and survives reboot and rebuild', () => {
  const dir = mkdtempSync(join(out, 'store-'));
  writeFileSync(join(dir, 'verify72'), old72);
  writeFileSync(join(dir, 'verify76'), old76);
  const boot = build(dir, '76', 'ON');
  assert.equal(boot(job), 'unknown 20 mismatch');
  assert.equal(boot(job), 'unknown 0 none');
  assert.equal(build(dir, '76', 'ON')(job), 'unknown 0 none');
  assert.equal(build(dir, '72', 'OFF')(old72), 'unknown 0 none');
  assert.equal(build(dir, '76', 'OFF')(old76), 'unknown 0 none');
  for (const [key, id] of [['verify72', old72], ['verify76', old76], ['refill76', job]]) {
    assert.equal(readFileSync(join(dir, key), 'utf8'), id);
  }
});

const next = '01a2b66d-8c20-7dcb-8469-063c3f07c285';

test('second refill changes only the UUIDv7 and key from the original refill', () => {
  const first = join(out, 'first.h');
  const second = join(out, 'second.h');
  assert.equal(generate(first, '76', 'chalkcut_e2v', 'ON', 'OFF').status, 0);
  const header = readFileSync(first, 'utf8');
  assert.equal(createHash('sha256').update(header).digest('hex'),
    'b569b77f767ffd138c8a76d84b32af299716cb5991b0b6c12fae923cf37f84cd');
  assert.equal(generate(second, '76', 'chalkcut_e2v', 'OFF', 'ON').status, 0);
  assert.match(next, /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(readFileSync(second, 'utf8'), header.replaceAll(job, next).replace('refill76', 'refill76next'));
});

test('shared NVS permits one of each refill across boots and rebuilds', () => {
  const dir = mkdtempSync(join(out, 'pair-'));
  const first = build(dir, '76', 'ON');
  assert.equal(first(job, job), 'unknown 20 window');
  assert.equal(first(job, job), 'unknown 0 none');
  const second = build(dir, '76', 'OFF', 'ON');
  for (const id of [job, old72, old76, 'not-a-uuid']) assert.equal(second(id), 'denied 0 none');
  assert.ok(!existsSync(join(dir, 'refill76next')));
  assert.equal(second(next, next), 'unknown 20 window');
  assert.equal(second(next, next), 'unknown 0 none');
  assert.equal(build(dir, '76', 'OFF', 'ON')(next), 'unknown 0 none');
  assert.equal(build(dir, '76', 'ON')(job), 'unknown 0 none');
  assert.equal(readFileSync(join(dir, 'refill76'), 'utf8'), job);
  assert.equal(readFileSync(join(dir, 'refill76next'), 'utf8'), next);
});

test('second refill rejects a fragmented first reply without retrying', () => {
  const dir = mkdtempSync(join(out, 'late-'));
  writeFileSync(join(dir, 'refill76'), job);
  const second = build(dir, '76', 'OFF', 'ON');
  assert.equal(second(next, job), 'unknown 20 mismatch');
  assert.equal(second(next, next), 'unknown 0 none');
  assert.equal(readFileSync(join(dir, 'refill76'), 'utf8'), job);
});
