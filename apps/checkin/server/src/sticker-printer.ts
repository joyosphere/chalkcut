import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { deviceBearer, deviceTokenVerifier, issueStickerLabel } from '../../../api/checkin.js';
import { renderStickerZpl } from './render-sticker-zpl.js';

const path = '/api/device/sticker-labels';
const failures = { invalid_request: 400, unknown_gym: 404, conflict: 409, exhausted: 422 };
type Printer = { db: Pool; gym: string; now: () => Date };
type Body = { gym?: unknown; requestId?: unknown };

export function installStickerPrinter(server: FastifyInstance, printer: Printer, digest?: string) {
  if (digest === undefined) {
    // Leave the route unregistered. Do not echo the URL or parse a body on this 404.
    server.addHook('onRequest', async (request, reply) => {
      if (request.method === 'POST' && request.url.split('?', 1)[0] === path) {
        return reply.header('Cache-Control', 'no-store').code(404).send();
      }
    });
    return;
  }

  const verify = deviceTokenVerifier(digest);
  server.post<{ Body: Body }>(path, {
    async onRequest(request, reply) {
      reply.header('Cache-Control', 'no-store');
      const token = deviceBearer(request.raw);
      if (!token || !verify(token)) return reply.code(401).send();
    },
    errorHandler(error, _, reply) {
      // Parser errors happen before the handler. Never return the parser input or DB details.
      const clientError = error.statusCode && error.statusCode >= 400 && error.statusCode < 500;
      reply.code(clientError ? 400 : 500).send();
    },
  }, async ({ body }, reply) => {
    if (typeof body?.gym !== 'string' || !body.gym || Object.keys(body).length !== 2) return reply.code(400).send();
    if (body.gym !== printer.gym) return reply.code(404).send();
    const result = await issueStickerLabel(printer, printer.gym, body.requestId);
    if (result.status !== 'issued') return reply.code(failures[result.status]).send();
    return reply.type('text/plain').send(renderStickerZpl(result));
  });
}
