import { discovery } from 'openid-client';
import pg from 'pg';
import { buildCheckinApp } from './app.js';
import { readConfig } from './config.js';
import { describeFailure } from './describe-failure.js';
import { installHttp } from './http.js';

async function main() {
  const settings = readConfig(process.env);
  const db = new pg.Pool({ connectionString: settings.databaseUrl, ssl: settings.ssl, max: 5,
    connectionTimeoutMillis: 5000, query_timeout: 5000, idleTimeoutMillis: 30000 });
  db.on('error', () => { console.error('database_pool_error'); });
  let app: Awaited<ReturnType<typeof buildCheckinApp>> | undefined;
  try {
    await db.query('SELECT 1');
    app = await buildCheckinApp(settings, db,
      () => discovery(new URL('https://accounts.google.com'), settings.clientId, settings.clientSecret));
    const drain = await installHttp(app.getHttpAdapter().getInstance(), settings.assets, db, settings.sha);
    let closing = false;
    const shutdown = () => {
      if (closing) return;
      closing = true;
      drain();
      const timeout = setTimeout(() => { process.exit(1); }, 25000);
      timeout.unref();
      void app?.close().then(() => db.end()).then(() => { clearTimeout(timeout); }, () => { process.exitCode = 1; });
    };
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
    await app.listen(settings.port, '0.0.0.0');
    console.info('checkin_listening');
  } catch (error) {
    // Cleanup is best effort so the logged failure stays the original cause.
    await app?.close().catch(() => undefined);
    await db.end().catch(() => undefined);
    throw error;
  }
}
void main().catch((error: unknown) => {
  console.error(JSON.stringify({ event: 'checkin_startup_failed', ...describeFailure(error) }));
  process.exitCode = 1;
});
