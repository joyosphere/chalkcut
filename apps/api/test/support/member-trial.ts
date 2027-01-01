import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { Pool } from 'pg';
import { buildApi } from '../../checkin.js';
import { checkinSessions } from '../../checkin-session.js';
import { destinations } from '../../login-destination.js';

const { home, poster, onsite, clips } = destinations;
const returns = new Set<string>([home.done, poster.done, onsite.done, clips.done]);

type Trial = { db: Pool; gym: string; now: () => Date; samples?: ReadonlyMap<string, Buffer> };

export async function memberTrial({ db, gym, now, samples }: Trial) {
  const sessionSeconds = 3600;
  const app = await buildApi({ db, gym, now, login: { dev: true, sessionSeconds },
    openClipMedia: samples && (async key => {
      const bytes = samples.get(key);
      assert.ok(bytes);
      return { size: bytes.length, read: (start, end) => Readable.from(bytes.subarray(start, end + 1)) };
    }),
  });
  const api = app.getHttpAdapter().getInstance();
  const sessions = checkinSessions(db, now, sessionSeconds);
  const verifiedEmails = new Map<string, string>();
  // The library checks expiry against HTTP Date. Media streams write directly to the raw response.
  api.addHook('onRequest', async (req, reply) => {
    if (req.url === '/api/clips' || req.url.startsWith('/api/clips/media?')) {
      reply.raw.setHeader('Date', now().toUTCString());
    }
  });
  // Resolve the authenticated dev session before issuing a device pair for the same member.
  api.addHook('onSend', async (req, reply, body) => {
    const location = reply.getHeader('location');
    if (req.url.startsWith('/api/gyms/' + gym + '/auth/dev?') && reply.statusCode === 302 &&
        typeof location === 'string' && returns.has(location)) {
      const short = reply.getHeader('set-cookie');
      assert.ok(typeof short === 'string');
      const owner = await sessions.owner(short.split(';')[0]);
      assert.ok(owner);
      const { rows: [identity] } = await db.query(
        "SELECT issuer, subject FROM auth_identities WHERE user_id = $1 AND issuer = 'urn:chalkcut:dev-login'", [owner.userId]);
      assert.ok(identity && ['member-a', 'member-b'].includes(identity.subject));
      const email = identity.subject + '@example.invalid';
      const cookies = await sessions.issueLogin(identity, email);
      verifiedEmails.set(owner.userId, email);
      reply.removeHeader('set-cookie').header('set-cookie', cookies);
    }
    return body;
  });
  return { app, api, owner: sessions.owner, verifiedEmails };
}
