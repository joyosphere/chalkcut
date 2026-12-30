import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import pg from 'pg';

type Part = 'thumbnail' | 'original';
const sampleKey = (id: string, part: Part) => `demo:${id}:${part}`;

async function sample(part: Part) {
  const file = part === 'thumbnail'
    ? new URL('server/local/fixtures/clip-test-pattern.jpg', import.meta.resolve('@chalkcut/checkin/package.json'))
    : new URL(import.meta.resolve('@chalkcut/clip-library/local/clip-test-pattern.mp4'));
  const info = await lstat(file);
  if (!info.isFile() || !info.size) throw Error('Missing sample');
  return { size: info.size, read: (start: number, end: number) => createReadStream(file, { start, end }) };
}

export async function confirmSample(id: string, part: Part) {
  await sample(part);
  return sampleKey(id, part);
}

export async function openDemo(env: NodeJS.ProcessEnv) {
  const origin = env.PUBLIC_ORIGIN, id = env.CHALKCUT_DEMO;
  if (env.AUTH_MODE !== 'dev' || !origin || !/^https:\/\/localhost:[1-9]\d{0,4}$/.test(origin) || !URL.canParse(origin) ||
    env.NODE_ENV === 'production' || env.DATABASE_URL !== undefined || Object.keys(env).some(key => key.startsWith('PG')) ||
    !id || !/^[a-zA-Z0-9]{6}$/.test(id)) return;

  const host = `/tmp/chalkcut-pg.${id}`;
  const dir = await lstat(host);
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077)) return;
  const db = new pg.Pool({ host, database: 'chalkcut_demo', port: 5432, user: 'fixture', ssl: false, connectionTimeoutMillis: 3000 });
  try {
    const marker = await db.query(`SELECT WHERE current_setting('chalkcut.origin', true) = $1
      AND current_setting('listen_addresses') = '' AND current_setting('data_directory') = $2`, [origin, `${host}/data`]);
    if (marker.rowCount) return { db, openClipMedia };
  } catch (error) {
    await db.end();
    throw error;
  }
  await db.end();

  async function openClipMedia(key: string) {
    const { rows: [object] } = await db.query<{ clip_id: string; part: Part | null }>(
      'SELECT clip_id, part FROM clip_objects WHERE key = $1', [key]);
    if (!object?.part || key !== sampleKey(object.clip_id, object.part)) throw Error('Unknown sample');
    return sample(object.part);
  }
}
