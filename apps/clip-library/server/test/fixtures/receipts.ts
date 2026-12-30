import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { Part } from '../../src/modules/clip-uploads/contracts.js';

export const member = randomUUID(), other = randomUUID();
export const capture = new Date('2026-12-13T14:59:59Z'), midnight = new Date('2026-12-13T15:00:00Z');
export const stored = new Date(+midnight + 1000), now = () => new Date(+stored + 1000);
export const clipId = '0fdc0d41-97d2-46e2-871a-06483d17321c';

export function evidence(part: Part = 'thumbnail') {
  return {
    gym: 'east', clipId, part, immutableKey: `private/${part}@version-2`,
    markerId: 49, capturedAt: new Date(capture), storedAt: new Date(stored),
  };
}

export async function seed(db: Pool) {
  await db.query('TRUNCATE clips, clip_objects, sticker_claims, issued_sticker_labels');
  await db.query('INSERT INTO users (id) VALUES ($1), ($2) ON CONFLICT DO NOTHING', [member, other]);
  await db.query("INSERT INTO gyms (slug) VALUES ('east'), ('west'), ('empty') ON CONFLICT DO NOTHING");
  await db.query(`INSERT INTO sticker_claims (gym_id, registered_on, registered_at, code, owner, owner_user_id)
    SELECT id, DATE '2026-12-13', receipt_time, code, $1::uuid::text, verified FROM gyms CROSS JOIN (VALUES
      ('A', $3::timestamptz, $1::uuid), ('B', $3, $1), ('unknown', NULL, $1),
      ('infinite', '-infinity', $1), ('legacy', $3, NULL)
    ) claims(code, receipt_time, verified) WHERE slug IN ('east', 'west')
    UNION ALL SELECT id, '2026-12-14', $4, 'A', $2::uuid::text, $2::uuid FROM gyms WHERE slug = 'east'`,
    [member, other, capture, midnight]);
}

export async function issue(db: Pool, markerId = 0, at = capture, gym = 'east') {
  const code = randomUUID().replaceAll('-', '');
  await db.query(`INSERT INTO issued_sticker_labels (gym_id, marker_id, issued_at, request_id, qr_code)
    SELECT id, $2, $3, gen_random_uuid(), $4 FROM gyms WHERE slug = $1`, [gym, markerId, at, code]);
  return code;
}

export async function register(db: Pool, code: string, {
  gym = 'east', day = '2026-12-13', at = capture, user = member,
}: { gym?: string; day?: string; at?: Date; user?: string | null } = {}) {
  await db.query(`INSERT INTO sticker_claims (gym_id, registered_on, registered_at, code, owner, owner_user_id)
    SELECT id, $2, $3, $4, $5, $6 FROM gyms WHERE slug = $1`, [gym, day, at, code, member, user]);
}
