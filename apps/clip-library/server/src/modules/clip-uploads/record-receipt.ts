import type { Pool } from 'pg';
import type { Part, StoredMarkerObject, StoredObject } from './contracts.js';

type Options = { db: Pool; now: () => Date };
type Claim = { gym_id: number; owner_user_id: string; code: string };

// Internal only: the caller has already confirmed storage for this clip, part and key.
export async function recordReceipt(
  { db, now }: Options, id: string, part: Part, stored: StoredObject | StoredMarkerObject,
) {
  if (!id.trim()) throw new RangeError('A clip ID is required');
  const { gym, key, capturedAt, storedAt } = stored;
  const byMarker = 'markerId' in stored;
  const sticker = byMarker ? null : stored.sticker;
  const marker = byMarker ? stored.markerId : null;
  const validMarker = marker !== null && Number.isInteger(marker) && marker >= 0 && marker <= 49;
  const received = now();
  // JavaScript dates can precede PostgreSQL's timestamp range. Never send a signed ISO year.
  const capture = capturedAt instanceof Date && capturedAt.getUTCFullYear() > 0 && capturedAt <= received
    ? capturedAt.toISOString() : null;
  const confirmation = capture && capturedAt && capturedAt <= storedAt && storedAt <= received
    ? storedAt.toISOString() : '-infinity';
  const client = await db.connect();
  let discard = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    // Serialize receipt writers before reading either identity, including keys not yet inserted.
    await client.query('LOCK TABLE clips IN SHARE ROW EXCLUSIVE MODE');
    // Keep the matched gym, issued label and verified registration stable through the object write.
    const { rows: [claim] } = byMarker
      ? await client.query<Claim>(
        `SELECT c.gym_id, c.owner_user_id, c.code FROM issued_sticker_labels l
         JOIN gyms g ON g.id = l.gym_id
         JOIN sticker_claims c ON c.gym_id = l.gym_id AND c.registered_on = l.issued_on AND c.code = l.qr_code
         WHERE g.slug = $1 AND l.marker_id = $2 AND l.issued_on = ($3::timestamptz AT TIME ZONE 'Asia/Seoul')::date
           AND c.owner_user_id IS NOT NULL AND c.registered_at BETWEEN l.issued_at AND $3
         FOR SHARE`, [gym, validMarker ? marker : null, capture])
      : await client.query<Claim>(
        `SELECT gym_id, owner_user_id, code FROM sticker_claims JOIN gyms ON gyms.id = gym_id
         WHERE slug = $1 AND code = $2 AND registered_on = ($3::timestamptz AT TIME ZONE 'Asia/Seoul')::date
           AND owner_user_id IS NOT NULL AND isfinite(registered_at) AND registered_at <= $3`,
        [gym, sticker, capture]);
    const { rows: [keyOwner] } = await client.query<{ clip_id: string; part: Part | null }>(
      'SELECT clip_id, part FROM clip_objects WHERE key = $1', [key]);
    const role = await client.query('SELECT FROM clip_objects WHERE clip_id = $1 AND part = $2', [id, part]);

    let reason = null;
    if (keyOwner && keyOwner.clip_id !== id) {
      reason = 'key_conflict';
      await client.query("UPDATE clips SET blocked_reason = 'key_conflict' WHERE id = $1 AND blocked_reason IS NULL",
        [keyOwner.clip_id]);
    } else if (!key.trim() || !capture || (byMarker && !validMarker)) {
      reason = 'invalid_evidence';
    } else if (!claim) {
      reason = 'unattributed';
    } else if (keyOwner ? keyOwner.part !== part : role.rowCount) {
      reason = 'evidence_mismatch';
    }

    // Never replace the first attribution or clear an earlier quarantine.
    const { rows: [clip] } = await client.query<{ blocked_reason: string | null }>(
      `INSERT INTO clips (id, user_id, gym_id, sticker_code, captured_at, blocked_reason)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE SET blocked_reason = COALESCE(
         clips.blocked_reason, excluded.blocked_reason,
         CASE WHEN (clips.user_id, clips.gym_id, clips.sticker_code, clips.captured_at)
           IS DISTINCT FROM (excluded.user_id, excluded.gym_id, excluded.sticker_code, excluded.captured_at)
           THEN 'evidence_mismatch' END)
       RETURNING blocked_reason`,
      [id, reason ? null : claim.owner_user_id, claim?.gym_id, claim?.code ?? sticker, capture, reason]);

    // A withheld key remains occupied, but cannot replace a role or reset its retention clock.
    if (key.trim() && !keyOwner) {
      await client.query('INSERT INTO clip_objects (clip_id, key, part, stored_at) VALUES ($1, $2, $3, $4)',
        [id, key, clip.blocked_reason ? null : part, confirmation]);
    }
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}
