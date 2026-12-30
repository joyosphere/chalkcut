import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.ttf': 'font/ttf', '.woff2': 'font/woff2',
};
const pages = new Set(['/', '/gyms/theclimb-seongsu/checkin', '/gyms/theclimb-seongsu/checkin/sticker', '/clips', '/clips/']);

export async function installHttp(server: FastifyInstance, assets: string, db: { query(sql: string): Promise<unknown> }, sha = 'local') {
  const root = await realpath(assets);
  await stat(resolve(root, 'index.html'));
  let draining = false;
  server.addHook('onClose', async () => { draining = true; });
  server.get('/healthz', async (_, reply) => reply.header('Cache-Control', 'no-store').code(draining ? 503 : 200).send({ status: draining ? 'draining' : 'ok', sha }));
  server.get('/readyz', async (_, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (draining) return reply.code(503).send();
    try { await db.query('SELECT 1'); return reply.code(200).send(); }
    catch { return reply.code(503).send(); }
  });
  server.get('/*', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'same-origin');
    const pathname = new URL(request.url, 'http://internal').pathname;
    if (pathname.startsWith('/api/') || pathname.endsWith('.map') || pathname.includes('/.')) return reply.code(404).send();
    try {
      const file = await realpath(resolve(root, pages.has(pathname) ? 'index.html' : `.${decodeURIComponent(pathname)}`));
      if (!file.startsWith(root + sep) || !(await stat(file)).isFile()) return reply.code(404).send();
      const type = mime[extname(file)];
      if (!type) return reply.code(404).send();
      reply.header('Cache-Control', pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      return reply.type(type).send(createReadStream(file));
    } catch { return reply.code(404).send(); }
  });
  return () => { draining = true; };
}
