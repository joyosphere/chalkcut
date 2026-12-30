import type { Readable } from 'node:stream';
import type { TestContext } from 'node:test';
import pg from 'pg';
import { buildApi } from '../../checkin.js';
import { mediaStore, memberClips } from '../fixtures/member-clips.js';

const host = process.env.CHALKCUT_TEST_SOCKET;
if (!host || !/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host)) throw Error('Use npm test for a private PostgreSQL cluster');

export async function mediaSession(t: TestContext, source?: Readable) {
  const db = new pg.Pool({ host, database: 'postgres', port: 5432, user: 'fixture' });
  t.after(() => db.end());
  await db.query('TRUNCATE print_jobs, sticker_issuances, clip_objects, clips, sticker_claims, device_session_links, device_sessions, sessions, auth_identities, users');
  const stored = Date.parse('2026-11-25T08:00:00Z'), clock = { at: stored + 1000 };
  const store = mediaStore(source);
  const options = { db, now: () => new Date(clock.at), login: { dev: true as const, sessionSeconds: 604800 },
    openClipMedia: (key: string) => store.openClipMedia(key) };
  const app = await buildApi(options);
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  async function login(member: string) {
    const res = await fetch(`${base}/api/gyms/theclimb-seongsu/auth/dev?member=${member}`, { redirect: 'manual' });
    return res.headers.getSetCookie()[0].split(';')[0];
  }
  const a = await login('a');
  const user = (await db.query<{ user_id: string }>('SELECT user_id FROM sessions')).rows[0].user_id;
  const { clip, part } = memberClips(db, user, stored);
  await clip('a+1');
  return { db, store, a, user, clock, stored, login, part, base };
}
