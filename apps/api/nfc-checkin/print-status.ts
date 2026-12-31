import type { Pool } from 'pg';

type ReadPrint = (jobId: string) =>
  | { jobId: string; status: 'printed'; completedAt: number }
  | { jobId: string; status: 'unknown' }
  | { jobId: string; status: 'pending' | 'unsent' }
  | undefined;
type OwnedJob = { issued_at: Date; initial: boolean; requested_at: Date | number | null };

function printCompletion(job: OwnedJob, completedAt: number) {
  const requestedAt = +(job.requested_at ?? job.issued_at);
  if (!Number.isSafeInteger(completedAt) || !Number.isSafeInteger(requestedAt) ||
      requestedAt < +job.issued_at || completedAt < requestedAt) return 'invalid';
  // Only the original job was created with the issuance in the same transaction.
  return job.requested_at === null && !job.initial ? 'unknown' : 'printed';
}

export async function readPrintStatus(db: Pool, { jobId, userId }: { jobId: string; userId: string },
  now: () => Date, readPrint?: ReadPrint) {
  const { rows: [job] } = await db.query<OwnedJob>(`SELECT i.issued_at, j.requested_at, j.reprint_grant_id IS NULL AS initial
    FROM print_jobs j JOIN sticker_issuances i ON i.id = j.issuance_id
    WHERE j.id = $1 AND i.user_id = $2 AND i.ended_at IS NULL
      AND i.issued_on = ($3::timestamptz AT TIME ZONE 'Asia/Seoul')::date`, [jobId, userId, now()]);
  if (!job) return;

  const result = readPrint?.(jobId);
  if (result === undefined) return 'pending';
  if (result?.jobId !== jobId) throw Error('Mismatched print job');
  const { status } = result;
  if (status === 'pending' || status === 'unsent' || status === 'unknown') return status;
  if (status === 'printed' && result.completedAt <= +now()) {
    const completion = printCompletion(job, result.completedAt);
    if (completion !== 'invalid') return completion;
  }
  throw Error('Invalid print result');
}
