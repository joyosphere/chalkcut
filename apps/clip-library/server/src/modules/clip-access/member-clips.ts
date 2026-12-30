import type { Pool } from 'pg';
import { listedClip } from './clip-access.js';
import type { Listed, Use } from './contracts.js';

type MemberQuery = { db: Pool; now: () => Date };
type StorageTimes = { thumbnail_stored_at: Date; original_stored_at: Date | null };
type Receipt = StorageTimes & { id: string; gym: string; captured_at: Date };
type MemberClip = Listed & { gym: string; capturedAt: string };

const PREPARING_MS = 60 * 60 * 1000;
const storageTimes = 't.stored_at AS thumbnail_stored_at, o.stored_at AS original_stored_at';

// Check after each database read, including rechecks while waiting for media.
function visibleClip(id: string, row: StorageTimes, now: number) {
  if (row.original_stored_at === null && !(now < row.thumbnail_stored_at.getTime() + PREPARING_MS)) return;
  return listedClip(id, row.original_stored_at, now);
}

// Shared receipt scope: $1 is the verified member, $2 is server time.
// Each part is unique per clip. Reject invalid originals in WHERE, not ON:
// a failed LEFT JOIN would turn an expired original back into a preparing card.
const memberReceipts = `FROM clips c JOIN gyms g ON g.id = c.gym_id
  JOIN clip_objects t ON t.clip_id = c.id AND t.part = 'thumbnail'
  LEFT JOIN clip_objects o ON o.clip_id = c.id AND o.part = 'original'
  WHERE c.user_id = $1 AND c.blocked_reason IS NULL
    AND isfinite(c.captured_at) AND t.stored_at BETWEEN c.captured_at AND $2
    AND (o.clip_id IS NULL OR o.stored_at BETWEEN c.captured_at AND $2)`;

export async function listMemberClips({ db, now }: MemberQuery, memberId: string) {
  const { rows } = await db.query<Receipt>(
    `SELECT c.id, g.slug AS gym, c.captured_at, ${storageTimes}
     ${memberReceipts} ORDER BY c.captured_at DESC, c.id ASC`, [memberId, now()]);
  const at = now().getTime();
  const clips: MemberClip[] = [];
  for (const row of rows) {
    const clip = visibleClip(row.id, row, at);
    if (clip) clips.push({ ...clip, gym: row.gym, capturedAt: row.captured_at.toISOString() });
  }
  return clips;
}

type MediaResult<T> = { status: 'denied' | 'unavailable' }
  | { status: 'ready'; media: T; stillAuthorized: (client?: Pick<Pool, 'query'>) => Promise<boolean> };

// Only the injected reader receives the selected key, never the HTTP controller.
export async function openMemberMedia<T>(
  { db, now, openClipMedia }: MemberQuery & { openClipMedia?: (key: string) => Promise<T> },
  memberId: string, id: string, use: Use,
): Promise<MediaResult<T>> {
  async function authorizedKey(client: Pick<Pool, 'query'> = db) {
    const { rows: [row] } = await client.query<StorageTimes & { key: string | null }>(
      `SELECT CASE WHEN $4 = 'thumbnail' THEN t.key ELSE o.key END AS key, ${storageTimes}
       ${memberReceipts} AND c.id = $3`, [memberId, now(), id, use]);
    if (row?.key && visibleClip(id, row, now().getTime())) return row.key;
  }

  const key = await authorizedKey();
  if (!key) return { status: 'denied' };
  if (!openClipMedia) return { status: 'unavailable' };
  const media = await openClipMedia(key);
  const stillAuthorized = async (client?: Pick<Pool, 'query'>) => (await authorizedKey(client)) === key;
  if (!await stillAuthorized()) return { status: 'denied' };
  return { status: 'ready', media, stillAuthorized };
}
