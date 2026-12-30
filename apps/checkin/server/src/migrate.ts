import { resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { readConfig } from './config.js';
import { describeFailure } from './describe-failure.js';

// Explicit one-shot ECS command; never run a schema change during web-server startup.
async function main() {
  const config = readConfig(process.env);
  const pool = new pg.Pool({ connectionString: config.databaseUrl, ssl: config.ssl, max: 1, connectionTimeoutMillis: 5000 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: resolve('packages/db/migrations') });
  } finally { await pool.end(); }
}
void main().catch((error: unknown) => {
  console.error(JSON.stringify({ event: 'checkin_migration_failed', ...describeFailure(error) }));
  process.exitCode = 1;
});
