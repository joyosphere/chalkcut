import pg from 'pg';

type VerifiedTap = {
  tokenHash: string;
  userId: string;
  gymId: number;
  issuedAt: Date;
  touchedAt?: number; // Original verified contact in epoch milliseconds, not request arrival.
  dictionaryVersion: string;
  markers: readonly string[];
};
type IssuanceOutcome = 'created' | 'reprint' | 'used' | 'duplicate' | 'exhausted' | 'retry';
type JobTiming = { initial: boolean; requested_at: Date | number | null };
type ReadPrint = (jobId: string) =>
  | { jobId: string; status: 'printed'; completedAt: number }
  | { jobId: string; status: 'unknown'; responseLostAt?: number }
  | { jobId: string; status: 'pending' | 'unsent' }
  | undefined;
type ReadPrinter = () => { ready?: boolean; queueEmpty?: boolean } | undefined;

function validObservation(job: JobTiming, issuedAt: Date, observedAt: number) {
  if (!Number.isSafeInteger(observedAt) || observedAt < +issuedAt) return false;
  if (job.requested_at === null) return true;
  const requestedAt = +job.requested_at;
  return Number.isSafeInteger(requestedAt) && requestedAt >= +issuedAt && observedAt >= requestedAt;
}

export function printCompletion(job: JobTiming, issuedAt: Date, completedAt: number) {
  if (!validObservation(job, issuedAt, completedAt)) return 'invalid';
  // Only the original job was created with the issuance in the same transaction.
  return job.requested_at === null && !job.initial ? 'unknown' : 'printed';
}

// Isolated trials supply both readers independently of the tap.
export async function issueNfc(db: pg.Pool, tap: VerifiedTap, readPrint?: ReadPrint,
  readPrinter?: ReadPrinter): Promise<IssuanceOutcome> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // Match 0011's print_jobs → tap_grants order without blocking other issuers.
    await client.query('LOCK TABLE print_jobs IN ROW EXCLUSIVE MODE');
    const outcome = await record(client, tap, readPrint, readPrinter);
    await client.query(outcome === 'exhausted' ? 'ROLLBACK' : 'COMMIT');
    return outcome;
  } catch (error) {
    await client.query('ROLLBACK');
    if (error instanceof pg.DatabaseError && error.code === '40P01') return 'retry';
    throw error;
  } finally { client.release(); }
}

async function record(db: pg.PoolClient, tap: VerifiedTap, readPrint?: ReadPrint,
  readPrinter?: ReadPrinter): Promise<IssuanceOutcome> {
  const grant = await db.query(`INSERT INTO tap_grants (token_hash) VALUES ($1)
    ON CONFLICT (token_hash) DO NOTHING RETURNING id`, [tap.tokenHash]);
  if (!grant.rowCount) return 'used';
  // Serialize this member's taps before the member index and pattern exclusion can race.
  await db.query('SELECT FROM users WHERE id = $1 FOR NO KEY UPDATE', [tap.userId]);
  const current = await db.query<{ id: string; issued_at: Date }>(`SELECT id, issued_at FROM sticker_issuances
    WHERE user_id = $1 AND gym_id = $2 AND ended_at IS NULL
      AND issued_on = ($3::timestamptz AT TIME ZONE 'Asia/Seoul')::date FOR UPDATE`,
    [tap.userId, tap.gymId, tap.issuedAt]);
  const issuance = current.rows[0];
  if (issuance) {
    const { touchedAt } = tap;
    if (!readPrint || touchedAt === undefined || !Number.isSafeInteger(touchedAt) ||
      touchedAt > tap.issuedAt.getTime()) return 'duplicate';
    // A separate statement sees jobs committed while waiting for the issuance lock.
    // UUID order cannot prove insertion order. Check every job, including the last.
    const jobs = await db.query<JobTiming & { id: string }>(`SELECT id, reprint_grant_id IS NULL AS initial, requested_at
      FROM print_jobs WHERE issuance_id = $1`, [issuance.id]);
    if (!jobs.rows.some(job => job.initial)) return 'duplicate';
    let needsPrinterCheck = false;
    for (const job of jobs.rows) {
      const result = readPrint(job.id);
      if (result?.jobId !== job.id) return 'duplicate';
      if (result.status === 'printed') {
        const completion = printCompletion(job, issuance.issued_at, result.completedAt);
        if (completion === 'invalid' || result.completedAt >= touchedAt) return 'duplicate';
        if (completion === 'printed') continue;
      } else if (job.initial || result.status !== 'unknown' || result.responseLostAt === undefined ||
        !validObservation(job, issuance.issued_at, result.responseLostAt) || result.responseLostAt >= touchedAt) {
        return 'duplicate';
      }
      needsPrinterCheck = true;
    }
    if (needsPrinterCheck) {
      const printer = readPrinter?.();
      if (printer?.ready !== true || printer.queueEmpty !== true) return 'duplicate';
    }
    await db.query('INSERT INTO print_jobs (issuance_id, reprint_grant_id, requested_at) VALUES ($1, $2, $3)',
      [issuance.id, grant.rows[0].id, tap.issuedAt]);
    return 'reprint';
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
      await db.query('INSERT INTO print_jobs (issuance_id, requested_at) VALUES ($1, $2)',
        [issued.rows[0].id, tap.issuedAt]);
      return 'created';
    } catch (error) {
      if (!(error instanceof pg.DatabaseError && error.code === '23P01' &&
        error.constraint === 'sticker_issuances_marker_reuse')) throw error;
      await db.query('ROLLBACK TO candidate');
    }
  }
  return 'exhausted';
}
