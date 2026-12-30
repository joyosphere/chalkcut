import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { labelProgress } from './label-progress.js';
import type { queueSticker } from './queue-sticker.js';

type Queue = Parameters<typeof queueSticker>;
type Loopback = NonNullable<Queue[3]> & { directory: string };
const port = 17846, host = `127.0.0.1:${port}`, origin = `http://${host}`;

export async function startLabelStation(device: Queue[0], page: string, test?: Loopback, mode?: 'install-checked' | 'start') {
  let intent: { nonce: string; action: string } | undefined;
  let busy = false;
  const directory = test?.directory ?? join(homedir(), '.chalkcut-label-station');
  const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    const deny = (code: number) => res.writeHead(code).end();
    const h = req.headers;
    if (req.socket.remoteAddress !== '127.0.0.1' || h.host !== host ||
        (h.origin !== undefined && h.origin !== origin)) return deny(403);
    if (req.method === 'GET' && req.url === '/') {
      const { 'sec-fetch-site': site, 'sec-fetch-dest': dest, 'sec-fetch-mode': mode } = h;
      if ((h.referer !== undefined && h.referer !== `${origin}/`) ||
          (site !== undefined && site !== 'none' && site !== 'same-origin') ||
          (dest !== undefined && dest !== 'document') ||
          (mode !== undefined && mode !== 'navigate')) return deny(403);
      intent = undefined;
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
    }
    if (h.referer !== `${origin}/`) return deny(403);
    const status = req.method === 'GET' && req.url === '/status';
    try {
      if (busy) return deny(409);
      if (status) {
        intent = { nonce: randomUUID(), action: progress.action() };
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(intent));
      }
      const expected = req.url === '/confirm' ? '{"checked":true}' : '{"gym":"theclimb-seongsu"}';
      if (req.method !== 'POST' || h.origin !== origin || h['content-type'] !== 'application/json' ||
          h['content-encoding'] !== undefined || h['content-length'] !== String(expected.length) || await text(req) !== expected) return deny(403);
      if (!intent || h['x-intent'] !== intent.nonce || req.url !== `/${intent.action}`) return deny(409);
      const { action } = intent;
      intent = undefined;
      busy = true;
      try {
        const result = await progress.perform(action);
        return result === 'storage_failed' ? deny(503) : res.end(result);
      } finally { busy = false; }
    } catch {
      if (status || h['x-intent'] === intent?.nonce) intent = undefined;
      deny(503);
    }
  });
  const progress = labelProgress(directory, () => server.listening, device, test);
  server.listen({ host: '127.0.0.1', port, exclusive: true });
  await once(server, 'listening');
  if (mode === 'install-checked') {
    try { progress.initialize(true); } finally { server.close(); }
  } else if (mode === 'start') {
    try { progress.action(); } catch (error) { server.close(); throw error; }
  }
  return server;
}
