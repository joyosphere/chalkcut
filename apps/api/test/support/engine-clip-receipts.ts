import type { TestContext } from 'node:test';
import type { LookupClipStorage } from '@chalkcut/clip-library/server/confirm-clip-storage';
import pg from 'pg';
import { buildApi, buildRegistrationApi } from '../../checkin.js';
import { checkinSessions } from '../../checkin-session.js';
import { capturedAt, evidenceAt, gym } from '../fixtures/engine-clip-receipts.js';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Use npm test for a private cluster');
export const endpoint = '/api/engine/clip-receipts';

export async function receiptApi(t: TestContext) {
  const db = new pg.Pool({ host, port: 5432, user: 'fixture', database: 'postgres' });
  t.after(() => db.end());
  await db.query('TRUNCATE print_jobs, sticker_issuances, clips, clip_objects, issued_sticker_labels, sticker_claims, device_session_links, device_sessions, sessions, auth_identities, users');
  const clock = { at: +capturedAt }, now = () => new Date(clock.at);
  const sessions = checkinSessions(db, now, 8 * 86400);
  const login = async (subject: string) => (await sessions.issue({ issuer: 'urn:test', subject })).split(';')[0];
  const verifyClipWriter = async (token: string) => {
    if (token === 'offline') throw new Error('private verifier details');
    if (token === 'writer' || token === 'west') return { gym: token === 'writer' ? gym : 'west' };
  };
  const evidence = evidenceAt(now);
  const lookup = t.mock.fn<LookupClipStorage>(async target => evidence(target));
  async function start(omit?: 'writer' | 'storage' | 'both', generic = false) {
    const options = { db, gym, now, verifyEngineToken: async (token: string) => token === 'reader' ? gym : undefined,
      verifyClipWriter: omit === 'writer' || omit === 'both' ? undefined : verifyClipWriter,
      lookupClipStorage: omit === 'storage' || omit === 'both' ? undefined : lookup };
    const app = generic ? await buildRegistrationApi({ ...options, authenticate: async () => undefined })
      : await buildApi({ ...options, login: { dev: true, sessionSeconds: 8 * 86400 } });
    t.after(() => app.close());
    await app.listen(0, '127.0.0.1');
    return app.getUrl();
  }
  return { db, clock, now, login, lookup, evidence, start };
}
