import type { IncomingMessage } from 'node:http';
import type { Pool } from 'pg';
import { isTrialId, stationAuthorizer } from './station-authorization.js';

type AttemptReceipt = 'recorded' | 'denied';

export function trialStationAttempt(db: Pool, current: () => unknown) {
  const authorize = stationAuthorizer(current);
  return async (request: IncomingMessage, jobId: unknown): Promise<AttemptReceipt> => {
    const binding = authorize(request);
    if (!binding || !isTrialId(jobId)) return 'denied';

    // Validate the current mapping against the original claim in the same write.
    const { rowCount } = await db.query(`
      INSERT INTO station_trial.attempts (job_id)
      SELECT c.job_id FROM station_trial.claims c
      JOIN station_trial.queue q ON q.job_id = c.job_id AND q.printer_id = c.printer_id
      JOIN station_trial.printers p ON p.printer_id = c.printer_id AND p.gym_id = c.gym_id
      JOIN station_trial.gyms g ON g.gym_id = c.gym_id AND g.ledger_id = c.ledger_id
      WHERE c.job_id = $1 AND c.station_id = $2 AND c.gym_id = $3 AND c.printer_id = $4
      ON CONFLICT (job_id) DO NOTHING`,
    [jobId, binding.stationId, binding.gymId, binding.printerId]);
    return rowCount === 1 ? 'recorded' : 'denied';
  };
}
