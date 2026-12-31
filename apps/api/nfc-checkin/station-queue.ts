import type { PoolClient } from 'pg';
import type { TrialPrinter } from './types.js';

export function trialQueue(db: PoolClient, ledgerId: number, { printerId, gymId }: TrialPrinter) {
  async function wasClaimed(jobId: string) {
    const { rowCount } = await db.query(`SELECT FROM station_trial.claims c
      JOIN station_trial.queue q USING (job_id, printer_id)
      WHERE c.job_id = $1 AND c.gym_id = $2 AND c.ledger_id = $3`, [jobId, gymId, ledgerId]);
    return rowCount === 1;
  }

  async function enqueue(jobId: string) {
    // Lock one printer first so the next statement sees the previous writer's committed position.
    const mapping = await db.query(`SELECT FROM station_trial.printers p JOIN station_trial.gyms g USING (gym_id)
      WHERE p.printer_id = $1 AND g.gym_id = $2 AND g.ledger_id = $3
      FOR UPDATE OF p FOR SHARE OF g`, [printerId, gymId, ledgerId]);
    if (!mapping.rowCount) throw Error('Unregistered trial printer or gym');
    await db.query(`INSERT INTO station_trial.queue (job_id, printer_id, position)
      SELECT $1, $2::uuid, COALESCE(max(position), 0) + 1 FROM station_trial.queue WHERE printer_id = $2`,
      [jobId, printerId]);
  }

  return { wasClaimed, enqueue };
}
