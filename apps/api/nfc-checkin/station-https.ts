import { createServer } from 'node:https';
import pg, { type Pool } from 'pg';
import { trialStationAttempt } from './station-attempt.js';
import { isTrialId } from './station-authorization.js';
import { trialStationClaim } from './station-job-claim.js';
import type { TrialReporter } from './types.js';

const attemptPrefix = '/trial/attempt/';

export function trialStationHttps(db: Pool, current: () => unknown, tls: { key: Buffer; cert: string },
  report?: TrialReporter) {
  const claim = trialStationClaim(db, current);
  const attempt = trialStationAttempt(db, current);
  const server = createServer({ key: tls.key, cert: tls.cert }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const empty = (status: number) => res.writeHead(status).end();
    const jobId = req.url?.startsWith(attemptPrefix) ? req.url.slice(attemptPrefix.length) : undefined;
    if (req.method !== 'POST' || (req.url !== '/trial/claim' && !isTrialId(jobId)) ||
        req.headers['transfer-encoding'] !== undefined || (req.headers['content-length'] ?? '0') !== '0') {
      return empty(400);
    }

    try {
      if (jobId !== undefined) return empty(await attempt(req, jobId) === 'recorded' ? 204 : 403);
      const claimed = report?.beginClaim();
      const job = await claim(req);
      if (job === 'denied') return empty(403);
      if (!job) return empty(204);
      if (claimed && !claimed(job.jobId)) return empty(403);
      const memberKey = report?.memberKey(job.jobId);
      if (report && (!memberKey || job.dictionaryVersion !== 'trial-6x6' || !/^[01]{36}$/.test(job.markerBits))) {
        report.disconnect();
        return empty(403);
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ...job, memberKey }));
    } catch (error) {
      const route = jobId === undefined ? '/trial/claim' : '/trial/attempt';
      const kind = error instanceof pg.DatabaseError ? 'DatabaseError' : error instanceof Error ? 'Error' : 'NonError';
      console.error(JSON.stringify({ route, error: kind }));
      empty(500);
    }
  });
  // Keep the byte limit, but never hide a late duplicate Authorization field.
  server.maxHeadersCount = 0;
  return server;
}
