import type { Pool } from 'pg';
import type { TrialEvent, TrialPrinter, TrialReporter } from './types.js';

type Result = { jobId: string; status: 'unsent' | 'unknown' } | { jobId: string; status: 'printed'; completedAt: number };
type Job = { userId: string; email?: string; started?: number; result?: Result };

export function printSimulation(db: Pool, now: () => Date, station: string, printer: TrialPrinter) {
  const jobs = new Map<string, Job>();
  let active: { jobId: string; at: number } | undefined;
  let connection = 0;
  function close(jobId = active?.jobId) {
    if (!jobId) return;
    const job = jobs.get(jobId);
    if (job) job.result ??= { jobId, status: 'unknown' };
    if (active?.jobId === jobId) active = undefined;
  }
  function disconnect() {
    connection++;
    close();
  }
  function beginClaim() {
    const startedOn = connection;
    return (jobId: string) => {
      // A late DB response belongs to the old connection, not the current job.
      if (startedOn !== connection) {
        close(jobId);
        return false;
      }
      close();
      active = { jobId, at: +now() };
      return true;
    };
  }
  function readPrint(jobId: string, at = +now()) {
    const job = jobs.get(jobId);
    // The device times USB itself. The longer claim window only bounds a missing report.
    if (active?.jobId === jobId && at - active.at >= 20_000) close();
    if (job && !job.result && job.started !== undefined && at - job.started >= 10_000) {
      job.result = { jobId, status: 'unknown' };
    }
    return job?.result;
  }
  async function report(jobId: string, event: TrialEvent) {
    const job = jobs.get(jobId);
    if (!job || (typeof event === 'object' && 'device' in event && active?.jobId !== jobId)) return;
    const claim = await db.query(`SELECT FROM station_trial.claims c
      JOIN station_trial.queue q USING (job_id, printer_id)
      JOIN station_trial.printers p USING (printer_id, gym_id)
      JOIN station_trial.gyms g USING (gym_id, ledger_id)
      JOIN print_jobs j ON j.id = c.job_id
      JOIN sticker_issuances i ON i.id = j.issuance_id AND i.gym_id = c.ledger_id
      WHERE c.job_id = $1 AND c.station_id = $2 AND c.printer_id = $3 AND c.gym_id = $4
        AND i.user_id = $5 AND i.ended_at IS NULL`,
    [jobId, station, printer.printerId, printer.gymId, job.userId]);
    // Recheck after the last await so simultaneous reports cannot replace a decision.
    const at = +now();
    if (!claim.rowCount || readPrint(jobId, at)) return;
    if (typeof event === 'object' && 'device' in event) {
      job.result = event.device === 'candidate' ? { jobId, status: 'printed', completedAt: at }
        : { jobId, status: event.device };
    } else if (job.started === undefined) {
      if (event === 'start') job.started = at;
      if (event === 'unsent') job.result = { jobId, status: event };
    } else if (event === 'unknown') job.result = { jobId, status: event };
    else if (typeof event === 'object' && event.hvJobId === jobId && event.errors === false && event.remaining === 0 &&
      Number.isSafeInteger(event.hvAt) && Number.isSafeInteger(event.queriedAt) &&
      job.started < event.hvAt && event.hvAt < event.queriedAt && event.queriedAt < at) {
      job.result = { jobId, status: 'printed', completedAt: at };
    }
  }
  // Use the same immutable address snapshot as the member's completion screen.
  const memberKey: TrialReporter['memberKey'] = jobId => {
    const email = jobs.get(jobId)?.email;
    if (email === 'member-a@example.invalid') return 'member-a';
    if (email === 'member-b@example.invalid') return 'member-b';
  };
  return {
    report: Object.assign(report, { memberKey, beginClaim, disconnect }),
    bind(jobId: string, userId: string, email?: string) {
      jobs.set(jobId, { userId, email: email && /^[^\s@]+@example\.invalid$/.test(email) ? email : undefined });
      return () => jobs.delete(jobId);
    },
    email(jobId: string, userId: string) {
      const job = jobs.get(jobId);
      return job?.userId === userId ? job.email : undefined;
    },
    readPrint,
  };
}
