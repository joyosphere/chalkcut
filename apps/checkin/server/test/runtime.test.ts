import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { readConfig } from '../src/config.js';
import { installHttp } from '../src/http.js';

const env = { PUBLIC_ORIGIN: 'https://chalkcut.ddev.kim', DATABASE_URL: 'postgres://local:secret@localhost/test',
  STICKER_CODES: '["AA-1"]', AUTH_MODE: 'disabled' };

test('sessions default to seven days unless the deployment sets a shorter lifetime', () => {
  assert.equal(readConfig(env).sessionSeconds, 604800);
  assert.equal(readConfig({ ...env, SESSION_SECONDS: '86400' }).sessionSeconds, 86400);
});

test('strict config permits explicit disabled auth, verifies TLS and rejects unsafe or incomplete inputs', () => {
  const config = readConfig(env);
  assert.deepEqual(config.ssl, { rejectUnauthorized: true });
  assert.equal(config.port, 8080);
  assert.equal(readConfig({ ...env, STICKER_CODES: '[]' }).codes.size, 0);
  for (const change of [
    { AUTH_MODE: '' }, { AUTH_MODE: 'google' }, { PUBLIC_ORIGIN: 'http://chalkcut.ddev.kim' },
    { PUBLIC_ORIGIN: 'https://chalkcut.ddev.kim/path' }, { DATABASE_URL: 'postgres://localhost/db?sslmode=no-verify' },
    { AUTH_MODE: 'google', GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', STICKER_CODES: '[""]' },
    { STICKER_CODES: '["A","A"]' }, { STICKER_CODES: '[1]' }, { PORT: '0' },
    { SESSION_SECONDS: '604801' }, { DB_TLS: 'require' },
  ]) assert.throws(() => readConfig({ ...env, ...change }));
  assert.equal(readConfig({ ...env, DB_TLS: 'disable' }).ssl, false);
});

test('HTTP serves only public assets/pages, protects API, reports DB readiness and drain state', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'chalkcut-runtime-'));
  const server = Fastify();
  try {
    const assets = join(fixture, 'public');
    await mkdir(join(assets, 'assets'), { recursive: true });
    await writeFile(join(assets, 'index.html'), '<main>Check-in</main>');
    await writeFile(join(assets, 'assets/main.js'), 'console.log(1)');
    await writeFile(join(assets, 'assets/main.js.map'), 'private');
    await writeFile(join(fixture, 'outside.js'), 'private');
    await symlink(join(fixture, 'outside.js'), join(assets, 'escape.js'));
    let available = true;
    const drain = await installHttp(server, assets, { query: async () => {
      if (!available) throw Error('private database detail');
    } }, 'release-sha');
    assert.deepEqual((await server.inject('/healthz')).json(), { status: 'ok', sha: 'release-sha' });
    assert.equal((await server.inject('/readyz')).statusCode, 200);
    for (const path of ['/', '/gyms/theclimb-seongsu/checkin', '/gyms/theclimb-seongsu/checkin/sticker']) {
      const response = await server.inject(path);
      assert.equal(response.statusCode, 200);
      assert.match(response.headers['content-type'] as string, /text\/html/);
    }
    const asset = await server.inject('/assets/main.js');
    assert.equal(asset.statusCode, 200);
    assert.match(asset.headers['cache-control'] as string, /immutable/);
    for (const path of ['/api/missing', '/missing', '/assets/main.js.map', '/escape.js', '/%2e%2e/outside.js', '/.env']) {
      assert.equal((await server.inject(path)).statusCode, 404, path);
    }
    available = false;
    assert.equal((await server.inject('/readyz')).statusCode, 503);
    drain();
    assert.equal((await server.inject('/healthz')).statusCode, 503);
  } finally { await server.close(); await rm(fixture, { recursive: true }); }
});

test('View clips opens the library page under the same page rules, and only its exact path', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'chalkcut-clips-'));
  const server = Fastify();
  try {
    await writeFile(join(fixture, 'index.html'), '<main>Check-in</main>');
    await installHttp(server, fixture, { query: async () => undefined });
    const headers = ['content-type', 'cache-control', 'x-content-type-options', 'referrer-policy'];
    const entrance = await server.inject('/');
    const clips = await server.inject('/clips');
    assert.equal(clips.statusCode, 200);
    assert.equal(clips.body, entrance.body);
    assert.deepEqual(headers.map(name => clips.headers[name]), headers.map(name => entrance.headers[name]));
    const slash = await server.inject('/clips/');
    assert.equal(slash.statusCode, 200);
    assert.equal(slash.body, entrance.body);
    assert.deepEqual(headers.map(name => slash.headers[name]), headers.map(name => entrance.headers[name]));
    for (const path of ['/clips//', '/clips/x', '/unknown', '/gyms/theclimb-seongsu/checkin/']) {
      assert.equal((await server.inject(path)).statusCode, 404, path);
    }
  } finally { await server.close(); await rm(fixture, { recursive: true }); }
});
