import type { IncomingMessage } from 'node:http';
import type { Pool } from 'pg';
import { stationAuthorizer } from './station-authorization.js';

type TrialJob = { jobId: string; markerBits: string; dictionaryVersion: string };

export function trialStationClaim(db: Pool, current: () => unknown) {
  const authorize = stationAuthorizer(current);
  return async (request: IncomingMessage): Promise<TrialJob | 'denied' | undefined> => {
    const binding = authorize(request);
    if (!binding) return 'denied';

    // Validate only the queue head. A bad mapping must not advance the next member.
    const { rows } = await db.query<TrialJob>(`
      WITH head AS (
        SELECT job_id, printer_id FROM station_trial.queue q
        WHERE printer_id = $1
          AND NOT EXISTS (SELECT FROM station_trial.claims c WHERE c.job_id = q.job_id)
        ORDER BY position LIMIT 1
      ), eligible AS (
        SELECT j.id, g.gym_id, g.ledger_id, i.marker_bits, i.dictionary_version
        FROM head h JOIN station_trial.printers p ON p.printer_id = h.printer_id
        JOIN station_trial.gyms g ON g.gym_id = p.gym_id
        JOIN public.print_jobs j ON j.id = h.job_id
        JOIN public.sticker_issuances i ON i.id = j.issuance_id AND i.gym_id = g.ledger_id
        WHERE p.gym_id = $2 AND i.ended_at IS NULL
        FOR SHARE OF i
      ), claimed AS (
        INSERT INTO station_trial.claims (job_id, printer_id, station_id, gym_id, ledger_id)
        SELECT id, $1, $3, gym_id, ledger_id FROM eligible
        ON CONFLICT DO NOTHING RETURNING job_id
      )
      SELECT id AS "jobId", marker_bits AS "markerBits", dictionary_version AS "dictionaryVersion"
      FROM eligible JOIN claimed ON claimed.job_id = eligible.id`,
    [binding.printerId, binding.gymId, binding.stationId]);
    return rows[0];
  };
}
