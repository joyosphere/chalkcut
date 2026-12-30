import type { Pool } from 'pg';
import { type issueNfc, printCompletion } from './issuance.js';

type OwnedJob = Parameters<typeof printCompletion>[0] & { issued_at: Date };

export async function readPrintStatus(db: Pool, { jobId, userId }: { jobId: string; userId: string },
  now: () => Date, readPrint?: Parameters<typeof issueNfc>[2]) {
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
    const completion = printCompletion(job, job.issued_at, result.completedAt);
    if (completion !== 'invalid') return completion;
  }
  throw Error('Invalid print result');
}
