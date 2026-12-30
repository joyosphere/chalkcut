import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

type Options = { db: Pool; now: () => Date; randomBytes?: (size: number) => Buffer };
type Label = { markerId: number; qrCode: string };
type IssueOutcome =
  | ({ status: 'issued' } & Label)
  | { status: 'unknown_gym' | 'invalid_request' | 'conflict' | 'exhausted' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Only the device verifier supplies the gym slug. Issuing a label does not claim it for a member.
export async function issueStickerLabel(options: Options, gym: string, requestId: unknown): Promise<IssueOutcome> {
  if (typeof requestId !== 'string' || !uuid.test(requestId)) return { status: 'invalid_request' };
  const issuedAt = options.now().toISOString();
  const client = await options.db.connect();
  let discard = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const result = await allocate(client, gym, requestId, issuedAt, options.randomBytes ?? randomBytes);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

async function allocate(
  client: PoolClient, slug: string, requestId: string, issuedAt: string, draw: (size: number) => Buffer,
): Promise<IssueOutcome> {
  // Lock just this gym. Separate READ COMMITTED statements then see the previous issuer's commit.
  const { rows: [gym] } = await client.query<{ id: number; day: string }>(
    `SELECT id, ($2::timestamptz AT TIME ZONE 'Asia/Seoul')::date::text AS day
     FROM gyms WHERE slug = $1 FOR NO KEY UPDATE`, [slug, issuedAt]);
  if (!gym) return { status: 'unknown_gym' };

  const { rows: [prior] } = await client.query<{ label: Label | null }>(
    `SELECT CASE WHEN gym_id = $2 AND issued_on = $3
       THEN json_build_object('markerId', marker_id, 'qrCode', qr_code)
     END AS label FROM issued_sticker_labels WHERE request_id = $1`, [requestId, gym.id, gym.day]);
  if (prior) return prior.label ? { status: 'issued', ...prior.label } : { status: 'conflict' };

  const { rows: [free] } = await client.query<{ marker: number }>(
    `SELECT marker FROM generate_series(0, 49) marker
     WHERE NOT EXISTS (SELECT FROM issued_sticker_labels
       WHERE gym_id = $1 AND issued_on = $2 AND marker_id = marker)
     ORDER BY marker LIMIT 1`, [gym.id, gym.day]);
  if (!free) return { status: 'exhausted' };

  const qrCode = draw(16).toString('hex');
  // A different gym can win the global request ID or QR. Never return a winner by QR.
  const inserted = await client.query(
    `INSERT INTO issued_sticker_labels (gym_id, issued_at, request_id, marker_id, qr_code)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [gym.id, issuedAt, requestId, free.marker, qrCode]);
  if (!inserted.rowCount) return { status: 'conflict' };
  return { status: 'issued', markerId: free.marker, qrCode };
}
