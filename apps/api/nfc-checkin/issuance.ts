import pg from 'pg';
import { trialQueue } from './station-queue.js';
import type { TrialPrinter } from './types.js';

type VerifiedTap = {
  tokenHash: string;
  userId: string;
  gymId: number;
  issuedAt: Date;
  dictionaryVersion: string;
  markers: readonly string[];
  printer?: TrialPrinter;
  bind?: (jobId: string) => () => void;
};
type IssuanceOutcome = 'created' | 'reprint' | 'used' | 'duplicate' | 'exhausted' | 'retry';
type JobOutcome = Exclude<IssuanceOutcome, 'created' | 'reprint'> | { outcome: 'created' | 'reprint' | 'duplicate'; jobId: string };
type WasClaimed = (jobId: string) => boolean | Promise<boolean>;

export async function issueNfc(db: pg.Pool, tap: VerifiedTap, wasClaimed?: WasClaimed): Promise<IssuanceOutcome> {
  const result = await issueNfcJob(db, tap, wasClaimed);
  return typeof result === 'string' ? result : result.outcome;
}

export async function issueNfcJob(db: pg.Pool, tap: VerifiedTap, wasClaimed?: WasClaimed): Promise<JobOutcome> {
  const client = await db.connect();
  let unbind: (() => void) | undefined;
  try {
    await client.query('BEGIN');
    // Match 0011's print_jobs → tap_grants order without blocking other issuers.
    await client.query('LOCK TABLE print_jobs IN ROW EXCLUSIVE MODE');
    const outcome = await record(client, tap, wasClaimed);
    if (typeof outcome !== 'string' && outcome.outcome !== 'duplicate') unbind = tap.bind?.(outcome.jobId);
    await client.query(outcome === 'exhausted' ? 'ROLLBACK' : 'COMMIT');
    return outcome;
  } catch (error) {
    unbind?.();
    await client.query('ROLLBACK');
    if (error instanceof pg.DatabaseError && error.code === '40P01') return 'retry';
    throw error;
  } finally { client.release(); }
}

async function record(db: pg.PoolClient, tap: VerifiedTap, readClaim?: WasClaimed): Promise<JobOutcome> {
  const queue = tap.printer && trialQueue(db, tap.gymId, tap.printer);
  const grant = await db.query(`INSERT INTO tap_grants (token_hash) VALUES ($1)
    ON CONFLICT (token_hash) DO NOTHING RETURNING id`, [tap.tokenHash]);
  if (!grant.rowCount) return 'used';
  // Serialize this member's taps before the member index and pattern exclusion can race.
  await db.query('SELECT FROM users WHERE id = $1 FOR NO KEY UPDATE', [tap.userId]);
  const current = await db.query<{ id: string }>(`SELECT id FROM sticker_issuances
    WHERE user_id = $1 AND gym_id = $2 AND ended_at IS NULL
      AND issued_on = ($3::timestamptz AT TIME ZONE 'Asia/Seoul')::date FOR UPDATE`,
    [tap.userId, tap.gymId, tap.issuedAt]);
  const issuance = current.rows[0];
  if (issuance) {
    const wasClaimed = queue?.wasClaimed ?? readClaim;
    if (!wasClaimed) return 'duplicate';
    // Read the ledger after locking the issuance, including jobs not yet queued.
    const jobs = await db.query<{ id: string }>('SELECT id FROM print_jobs WHERE issuance_id = $1', [issuance.id]);
    if (!jobs.rowCount) return 'duplicate';
    for (const job of jobs.rows) {
      if (!await wasClaimed(job.id)) return { outcome: 'duplicate', jobId: job.id };
    }
    const job = await db.query(`INSERT INTO print_jobs (issuance_id, reprint_grant_id, requested_at)
      VALUES ($1, $2, $3) RETURNING id`,
      [issuance.id, grant.rows[0].id, tap.issuedAt]);
    await queue?.enqueue(job.rows[0].id);
    return { outcome: 'reprint', jobId: job.rows[0].id };
  }
  const candidates = await db.query<{ bits: string }>(`SELECT bits FROM unnest($1::text[]) WITH ORDINALITY c(bits, n)
    ORDER BY EXISTS (SELECT FROM sticker_issuances WHERE gym_id = $2
      AND marker_rotation_key(marker_bits) = marker_rotation_key(c.bits)), n`, [tap.markers, tap.gymId]);
  // Let the ledger arbitrate competing reservations, including rotated patterns and ended rows.
  await db.query('SAVEPOINT candidate');
  for (const { bits } of candidates.rows) {
    try {
      const issued = await db.query(`INSERT INTO sticker_issuances
        (tap_grant_id, user_id, gym_id, issued_at, dictionary_version, marker_bits)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (gym_id, issued_on, user_id) WHERE ended_at IS NULL DO NOTHING RETURNING id`,
        [grant.rows[0].id, tap.userId, tap.gymId, tap.issuedAt, tap.dictionaryVersion, bits]);
      if (!issued.rowCount) return 'duplicate';
      const job = await db.query('INSERT INTO print_jobs (issuance_id, requested_at) VALUES ($1, $2) RETURNING id',
        [issued.rows[0].id, tap.issuedAt]);
      await queue?.enqueue(job.rows[0].id);
      return { outcome: 'created', jobId: job.rows[0].id };
    } catch (error) {
      if (!(error instanceof pg.DatabaseError && error.code === '23P01' &&
        error.constraint === 'sticker_issuances_marker_reuse')) throw error;
      await db.query('ROLLBACK TO candidate');
    }
  }
  return 'exhausted';
}
