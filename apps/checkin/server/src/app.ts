import type { FastifyReply } from 'fastify';
import type { Configuration } from 'openid-client';
import type pg from 'pg';
import { buildApi, buildRegistrationApi, deviceTokenVerifier } from '../../../api/checkin.js';
import type { readConfig } from './config.js';
import { installStickerPrinter } from './sticker-printer.js';

function engineReader(digest: string | undefined, gym: string) {
  if (digest === undefined) return undefined;
  const verify = deviceTokenVerifier(digest);
  return async (token: string) => verify(token) ? gym : undefined;
}

// The auth mode alone picks the login: the dev sign-in only in `dev`, Google only in `google`, neither in `disabled`.
export async function buildCheckinApp(settings: ReturnType<typeof readConfig>, db: pg.Pool, discover: () => Promise<Configuration>) {
  const { authMode, sessionSeconds, engineReaderTokenSha256 } = settings;
  const venue = { db, gym: 'theclimb-seongsu', now: () => new Date() };
  const registration = { ...venue, verifyEngineToken: engineReader(engineReaderTokenSha256, venue.gym) };
  let app: Awaited<ReturnType<typeof buildApi>>;
  if (authMode === 'dev') {
    app = await buildApi({ ...registration, login: { dev: true, sessionSeconds } });
  } else if (authMode === 'google') {
    app = await buildApi({ ...registration, login: { config: await discover(), origin: settings.origin,
      sessionSeconds, report: diagnostic => { console.error(JSON.stringify(diagnostic)); } } });
  } else {
    app = await buildRegistrationApi({ ...registration, authenticate: async () => undefined });
    app.getHttpAdapter().getInstance().get('/api/gyms/theclimb-seongsu/auth/google',
      async (_: unknown, reply: FastifyReply) => reply.header('Cache-Control', 'no-store').code(503).send());
  }
  installStickerPrinter(app.getHttpAdapter().getInstance(), venue, settings.printerTokenSha256);
  return app;
}
