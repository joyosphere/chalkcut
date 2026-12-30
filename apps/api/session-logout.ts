import type { FastifyInstance } from 'fastify';
import type { checkinSessions } from './checkin-session.js';
import { isDevOrigin } from './dev-login.js';

export function installSessionLogout(server: FastifyInstance, origin: URL | 'dev', end: ReturnType<typeof checkinSessions>['end']) {
  server.post('/api/session/logout', {
    async onRequest(req, reply) {
      reply.header('Cache-Control', 'no-store');
      const sameOrigin = origin === 'dev' ? isDevOrigin(req) : req.headers.origin === origin.origin;
      const site = req.headers['sec-fetch-site'];
      const action = req.headers['x-checkin-action'], context = req.headers['x-logout-context'];
      const valid = context === undefined ? action === 'sign-out'
        : action === 'sign-out-bound' && typeof context === 'string' && context.length > 0;
      if (!sameOrigin || (site !== undefined && site !== 'same-origin') || !valid) {
        return reply.code(403).send();
      }
    },
    errorHandler(error, _, reply) {
      // Parsing can fail before the handler. Keep both parser and database details private.
      const clientError = error.statusCode && error.statusCode >= 400 && error.statusCode < 500;
      reply.code(clientError ? 400 : 500).send();
    },
  }, async (req, reply) => {
    const expired = await end(req.headers.cookie, req.headers['x-logout-context']?.toString());
    if (expired === false) return reply.code(409).send();
    if (!expired) return reply.code(400).send();
    return reply.header('Set-Cookie', expired).code(204).send();
  });
}
