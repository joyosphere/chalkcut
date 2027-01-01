import type { Pool } from 'pg';
import { trialStationHttps } from '../../nfc-checkin/station-https.js';
import type { TrialPrinter, TrialReporter } from '../../nfc-checkin/types.js';

type StationQueue = {
  db: Pool;
  station: string;
  printer: TrialPrinter;
  tokenHash: string;
  tls: { key: Buffer; cert: string };
  report: TrialReporter;
};

// Reuse the member trial's committed jobs and its per-job result channel.
export function stationQueue({ db, station, printer, tokenHash, tls, report }: StationQueue) {
  const binding = { stationId: station, gymId: printer.gymId, printerId: printer.printerId, tokenHash };
  const server = trialStationHttps(db, () => [binding], tls, jobId => report.memberKey(jobId));
  return { server, report };
}
