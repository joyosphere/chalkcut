import { confirmClipStorage, type LookupClipStorage } from '@chalkcut/clip-library/server/confirm-clip-storage';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { deviceBearer } from './device-token.js';

export type ReceiptOptions = {
  // Intentionally incompatible with the marker reader's string result.
  verifyClipWriter?: (token: string) => Promise<{ gym: string } | undefined>;
  lookupClipStorage?: LookupClipStorage;
};
type Options = Required<ReceiptOptions> & { db: Pool; now: () => Date };
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function notice(raw: string) {
  // Neither permitted name nor value contains a colon. Reject duplicate keys before JSON.parse collapses them.
  if (raw.split(':', 4).length !== 3) return;
  let value: { clipId?: unknown; part?: unknown } | null;
  try { value = JSON.parse(raw); } catch { return; }
  if (!value || Object.keys(value).length !== 2) return;
  const { clipId, part } = value;
  if (typeof clipId !== 'string' || !uuidV4.test(clipId) || (part !== 'thumbnail' && part !== 'original')) return;
  return { clipId, part } as const;
}

export function installClipReceipts(server: FastifyInstance, { db, now, verifyClipWriter, lookupClipStorage: lookup }: Options) {
  server.register(async scope => {
    scope.decorateRequest('receiptGym', '');
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_, raw, done) => done(null, raw));
    scope.post<{ Body: string }>('/api/engine/clip-receipts', {
      async onRequest(request, reply) {
        reply.header('Cache-Control', 'no-store');
        const token = deviceBearer(request.raw);
        try {
          const writer = token ? await verifyClipWriter(token) : undefined;
          if (!writer?.gym) return reply.code(401).send();
          request.setDecorator('receiptGym', writer.gym);
        } catch { return reply.code(500).send(); }
      },
      errorHandler(error, _, reply) {
        const input = error.statusCode && error.statusCode >= 400 && error.statusCode < 500;
        reply.code(input ? 400 : 500).send();
      },
    }, async (request, reply) => {
      const input = request.body && notice(request.body);
      if (!input || request.url.includes('?')) return reply.code(400).send();
      try {
        const result = await confirmClipStorage({ db, now, lookup }, request.getDecorator<string>('receiptGym'), input);
        return reply.code(result === 'committed' ? 204 : 409).send();
      } catch { return reply.code(500).send(); }
    });
  });
}
