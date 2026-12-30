import { Readable } from 'node:stream';
import type { Pool } from 'pg';

// Synthetic persisted receipts, including the -infinity marker used for an invalid original.
export function memberClips(db: Pool, user: string, stored: number) {
  const captured = stored - 1000;
  async function clip(id: string, reason: 'unattributed' | 'key_conflict' | null = null, at = captured, gym = 'theclimb-seongsu') {
    await db.query(`INSERT INTO clips (id, user_id, gym_id, sticker_code, captured_at, blocked_reason)
      SELECT $1, $2, id, 'private-code', $3, $4 FROM gyms WHERE slug = $5`,
      [id, reason === 'unattributed' ? null : user, new Date(at), reason, gym]);
  }
  async function part(id: string, role: 'thumbnail' | 'original' | null, at: Date | string = new Date(stored)) {
    await db.query(`INSERT INTO clip_objects (clip_id, key, part, stored_at) VALUES ($1, $2, $3, $4)
      ON CONFLICT (clip_id, part) DO NOTHING`, [id, 'private/' + id + '/' + role, role, at]);
  }
  return { clip, part, captured };
}

export function mediaStore(source?: Readable) {
  const opened: string[] = [], reads: number[][] = [];
  async function openClipMedia(key: string) {
    opened.push(key);
    const bytes = Buffer.from(key.endsWith('/thumbnail') ? 'JPEG' : 'video');
    return { size: bytes.length, read(start: number, end: number) {
      reads.push([start, end]);
      return source ?? Readable.from(bytes.subarray(start, end + 1));
    } };
  }
  return { openClipMedia, opened, reads };
}
