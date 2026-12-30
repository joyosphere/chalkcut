import { execFileSync } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';
import { build } from 'vite';
import { buildApi, issueStickerLabel } from '../../../api/checkin.js';
import { describeFailure } from '../src/describe-failure.js';
import { installHttp } from '../src/http.js';
import { withDemoDatabase } from './database.js';
import { openDemo } from './demo.js';

const gym = 'theclimb-seongsu';
let stage = 'https';

async function prepareWeb(settings: NodeJS.ProcessEnv) {
  const root = `/tmp/chalkcut-pg.${settings.CHALKCUT_DEMO}`;
  stage = 'certificate';
  const pem = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost',
    '-keyout', process.platform === 'darwin' ? '/dev/stdout' : '-'],
  { cwd: root, stdio: 'pipe' });
  const assets = `${root}/web`;
  stage = 'web-build';
  await build({ root: 'apps/web', configFile: false, envDir: false, logLevel: 'silent',
    plugins: [vanillaExtractPlugin()], build: { outDir: assets, emptyOutDir: false } });
  return { assets, pem };
}

async function localApi(demo: NonNullable<Awaited<ReturnType<typeof openDemo>>>) {
  const venue = { ...demo, gym, now: () => new Date() };
  // Match the two synthetic PNGs. Issuance never claims a label for either member.
  for (const byte of [0x11, 0x22]) {
    const randomBytes = (size: number) => Buffer.alloc(size, byte);
    const label = await issueStickerLabel({ ...venue, randomBytes }, venue.gym, randomUUID());
    if (label.status !== 'issued') throw Error('Local label unavailable');
  }
  return buildApi({ ...venue, login: { dev: true, sessionSeconds: 3600 } });
}

async function start() {
  const stop = Promise.withResolvers<void>();
  process.on('SIGINT', stop.resolve).on('SIGTERM', stop.resolve);
  const server = createServer();
  const sockets = new Set<Socket>();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  function closeHttps() {
    if (server.listening) server.close();
    for (const socket of sockets) socket.destroy();
  }
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    stage = 'database';
    await withDemoDatabase(port, async settings => {
      const { assets, pem } = await prepareWeb(settings);
      stage = 'database';
      const demo = await openDemo(settings);
      if (!demo) throw Error('Invalid local database');
      let app: Awaited<ReturnType<typeof buildApi>> | undefined;
      try {
        stage = 'api';
        app = await localApi(demo);
        const http = app.getHttpAdapter().getInstance();
        await installHttp(http, assets, demo.db);
        await app.init();
        await http.ready();
        server.on('request', (req, res) => {
          if (req.headers.host !== `localhost:${port}`) return res.writeHead(403).end();
          http.routing(req, res);
        });
        stage = 'certificate';
        server.setSecureContext({ key: pem, cert: pem });
        console.log(`${settings.PUBLIC_ORIGIN}/gyms/${gym}/checkin
Temporary localhost certificate SHA256 ${new X509Certificate(pem).fingerprint256}
Sign in as member A or B, then choose a photo:
apps/checkin/server/local/fixtures/label-A.png
apps/checkin/server/local/fixtures/label-B.png
After registration, run in a second terminal at the repository root (replace A with B for member B):
env -i PATH="$PATH" AUTH_MODE=dev PUBLIC_ORIGIN=${settings.PUBLIC_ORIGIN} CHALKCUT_DEMO=${settings.CHALKCUT_DEMO} node apps/checkin/server/.build/local/checkin/server/local/add-clips.js A
Ctrl+C to stop`);
        await stop.promise;
        stage = 'shutdown';
      } finally {
        closeHttps();
        try { await app?.close(); } finally { await demo.db.end(); }
      }
    });
  } finally {
    closeHttps();
  }
}

start().catch((error: unknown) => {
  const { name, code } = describeFailure(error);
  const status = error instanceof Error && 'status' in error && Number.isInteger(error.status) ? error.status : undefined;
  console.error(JSON.stringify({ event: 'Local demo failed', stage, name, code, status }));
  process.exitCode = 1;
});
