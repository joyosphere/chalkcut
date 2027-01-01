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
  const server = trialStationHttps(db, () => [binding], tls, report);
  // station_loop.c emits one LF-terminated verdict. recorded only acknowledges the attempt.
  async function line(text: string) {
    const match = /^(candidate|not sent|unknown) id=([0-9a-f-]{36}) recorded=([01]) entered=([01])$/.exec(text);
    if (!match) return;
    const [, outcome, jobId, recorded, entered] = match;
    if (entered === '0' && (recorded === '1' || outcome === 'candidate')) return;
    const device = outcome === 'candidate' ? 'candidate' : outcome === 'not sent' ? 'unsent' : 'unknown';
    await report(jobId, { device });
  }
  return { server, report, line, disconnect: report.disconnect };
}
