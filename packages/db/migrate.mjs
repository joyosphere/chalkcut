import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

const host = process.env.CHALKCUT_TEST_SOCKET ?? '';
const database = process.env.CHALKCUT_TEST_DATABASE ?? 'postgres';
if (!/^\/tmp\/chalkcut-pg\.[A-Za-z0-9]+$/.test(host) ||
    !['postgres', 'migration_test', 'legacy_test'].includes(database)) {
  throw Error('A private local PostgreSQL fixture is required');
}
const pool = new pg.Pool({ host, database, user: 'fixture', port: 5432 });
try {
  await migrate(drizzle(pool), { migrationsFolder: fileURLToPath(new URL('./migrations', import.meta.url)) });
} finally {
  await pool.end();
}
