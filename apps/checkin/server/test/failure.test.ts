import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { ConfigError, readConfig } from '../src/config.js';
import { describeFailure } from '../src/describe-failure.js';

const env = { PUBLIC_ORIGIN: 'https://chalkcut.ddev.kim', DATABASE_URL: 'postgres://local:secret@localhost/test',
  STICKER_CODES: '["AA-1"]', AUTH_MODE: 'disabled' };
// Compiled to apps/checkin/server/.build/checkin/server/test; migrations resolve from the repository root.
const root = fileURLToPath(new URL('../../../../../../../', import.meta.url));

async function closedPort() {
  const server = createServer();
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
  return port;
}

function run(entry: 'main' | 'migrate', overrides: Record<string, string | undefined>) {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL(`../src/${entry}.js`, import.meta.url))], {
    cwd: root, encoding: 'utf8', timeout: 30000, env: { PATH: process.env.PATH, ...env, DB_TLS: 'disable', ...overrides },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  return result.stderr;
}

test('config validation fails with value-free ConfigError messages', () => {
  assert.throws(() => readConfig({ ...env, DATABASE_URL: 'not a url: top-secret' }), (error) => {
    assert.ok(error instanceof ConfigError);
    assert.equal(error.name, 'ConfigError');
    assert.equal(error.message, 'Invalid DATABASE_URL');
    return true;
  });
  assert.throws(() => readConfig({ ...env, PUBLIC_ORIGIN: 'chalkcut' }), { name: 'ConfigError', message: 'Invalid PUBLIC_ORIGIN' });
  assert.throws(() => readConfig({ ...env, DATABASE_URL: '' }), { name: 'ConfigError', message: 'Missing DATABASE_URL' });
  assert.throws(() => readConfig({ ...env, STICKER_CODES: '[' }), { name: 'ConfigError', message: 'Invalid STICKER_CODES' });
});

test('failure descriptions keep only name and code, and the message only for config errors', () => {
  assert.deepEqual(describeFailure(new ConfigError('Missing DATABASE_URL')), { name: 'ConfigError', message: 'Missing DATABASE_URL' });
  assert.deepEqual(describeFailure(Object.assign(new Error('password authentication failed for user "chalkcut"'), { name: 'error', code: '28P01' })), { name: 'error', code: '28P01' });
  assert.deepEqual(describeFailure(Object.assign(new Error('connect ECONNREFUSED 10.42.10.5:5432'), { code: 'ECONNREFUSED' })), { name: 'Error', code: 'ECONNREFUSED' });
  assert.deepEqual(describeFailure(Object.assign(new TypeError('Invalid URL'), { code: 'ERR_INVALID_URL', input: 'postgres://u:secret@h' })), { name: 'TypeError', code: 'ERR_INVALID_URL' });
  assert.deepEqual(describeFailure(Object.assign(new Error('token=abc'), { name: 'Bearer abc', code: 'postgres://u:secret@h' })), { name: 'Error' });
  assert.deepEqual(describeFailure('postgres://u:secret@h'), { name: 'NonError' });
  // Drizzle wraps driver failures; the driver's code lives on the cause, the query and params on the wrapper.
  const refused = Object.assign(new Error('connect ECONNREFUSED 10.42.10.5:5432'), { code: 'ECONNREFUSED' });
  const wrapped = Object.assign(new Error('Failed query: select secret', { cause: refused }), { params: ['top-secret'] });
  assert.deepEqual(describeFailure(wrapped), { name: 'Error', cause: { name: 'Error', code: 'ECONNREFUSED' } });
  assert.deepEqual(describeFailure(new Error('outer', { cause: 'postgres://u:secret@h' })), { name: 'Error' });
});

test('migration failure logs the event with the error name and code but no connection details', async () => {
  const port = await closedPort();
  const stderr = run('migrate', { DATABASE_URL: `postgres://chalkcut:top-secret@127.0.0.1:${port}/chalkcut` });
  assert.deepEqual(JSON.parse(stderr.trim()), { event: 'checkin_migration_failed', name: 'Error', cause: { name: 'Error', code: 'ECONNREFUSED' } });
  assert.ok(!stderr.includes('top-secret') && !stderr.includes(String(port)));
});

test('startup failure logs config errors by message and connection errors by code only', async () => {
  assert.deepEqual(JSON.parse(run('main', { DATABASE_URL: undefined }).trim()), { event: 'checkin_startup_failed', name: 'ConfigError', message: 'Missing DATABASE_URL' });
  const port = await closedPort();
  const stderr = run('main', { DATABASE_URL: `postgres://chalkcut:top-secret@127.0.0.1:${port}/chalkcut` });
  assert.deepEqual(JSON.parse(stderr.trim()), { event: 'checkin_startup_failed', name: 'Error', code: 'ECONNREFUSED' });
  assert.ok(!stderr.includes('top-secret') && !stderr.includes(String(port)));
});

test('dev auth on a non-loopback origin stops startup without naming the origin', () => {
  for (const origin of ['https://chalkcut.ddev.kim', 'https://localhost.example.com']) {
    const stderr = run('main', { AUTH_MODE: 'dev', PUBLIC_ORIGIN: origin });
    assert.deepEqual(JSON.parse(stderr.trim()), { event: 'checkin_startup_failed', name: 'ConfigError', message: 'Invalid PUBLIC_ORIGIN' });
    assert.ok(!stderr.includes('ddev') && !stderr.includes('example'));
  }
});

test('L4-2: printer digests must be exactly 64 lowercase hex digits', () => {
  for (const value of ['', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'z'.repeat(64), `${'a'.repeat(64)}\n`]) {
    assert.throws(() => readConfig({ ...env, STICKER_PRINTER_TOKEN_SHA256: value }),
      { name: 'ConfigError', message: 'Invalid STICKER_PRINTER_TOKEN_SHA256' });
  }
});

test('L4-2: invalid printer config stops startup without logging the value', async () => {
  const DATABASE_URL = `postgres://fixture@127.0.0.1:${await closedPort()}/test`;
  const stderr = run('main', { DATABASE_URL, STICKER_PRINTER_TOKEN_SHA256: 'not-a-digest' });
  assert.deepEqual(JSON.parse(stderr), { event: 'checkin_startup_failed', name: 'ConfigError', message: 'Invalid STICKER_PRINTER_TOKEN_SHA256' });
});

const readerDigest = randomBytes(32).toString('hex');
const invalidReader = { name: 'ConfigError', message: 'Invalid ENGINE_READER_TOKEN_SHA256' };

test('L3c-1: reader digests must be exactly 64 lowercase hex digits', () => {
  const suffix = readerDigest.slice(1);
  for (const value of ['', suffix, `${readerDigest}0`, `A${suffix}`, `z${suffix}`, `${readerDigest}\n`, ` ${readerDigest}`]) {
    assert.throws(() => readConfig({ ...env, ENGINE_READER_TOKEN_SHA256: value }), invalidReader);
  }
});

for (const [reason, value] of [['malformed', `${readerDigest}!`], ['shared', readerDigest]]) {
  test(`L3c-1: ${reason} reader digest stops startup without logging credentials`, async () => {
    const DATABASE_URL = `postgres://fixture@127.0.0.1:${await closedPort()}/test`;
    const credentials = { ENGINE_READER_TOKEN_SHA256: value, STICKER_PRINTER_TOKEN_SHA256: readerDigest };
    const stderr = run('main', { DATABASE_URL, ...credentials });
    assert.ok(!stderr.includes(readerDigest));
    assert.deepEqual(JSON.parse(stderr), { event: 'checkin_startup_failed', ...invalidReader });
    assert.throws(() => readConfig({ ...env, ...credentials }), invalidReader);
  });
}
