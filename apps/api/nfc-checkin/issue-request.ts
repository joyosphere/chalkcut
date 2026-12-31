import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import type { checkinSessions } from '../checkin-session.js';
import { issueNfcJob, type issueNfc } from './issuance.js';
import { readPrintStatus } from './print-status.js';
import { printSimulation } from './print-simulation.js';
import { tapActivationTrial, type TapContact } from './tap-activation.js';
import type { TrialPrinter, TrialReporter } from './types.js';

export type NfcTrial = {
  station: string;
  printer?: TrialPrinter;
  simulation?: { verifiedEmails: ReadonlyMap<string, string>; connect(report: TrialReporter): void };
  windowMs: 15000 | 30000;
  markers: readonly string[];
  dictionaryVersion: string;
  readContact(tokenHash: string, signal: AbortSignal): Promise<TapContact | undefined>;
  readPrint?: Parameters<typeof readPrintStatus>[3];
  wasClaimed?: Parameters<typeof issueNfc>[2];
};
type Context = { db: Pool; now: () => Date; gym: string; origin: URL; owner: ReturnType<typeof checkinSessions>['owner'] };
const status = { created: 201, reprint: 201, used: 409, duplicate: 409, exhausted: 503, retry: 503 } satisfies
  Record<Awaited<ReturnType<typeof issueNfc>>, number>;
const uuidV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const guidance = '/api/nfc/print-guidance';

export function installNfcTrial(server: FastifyInstance, context: Context, trial: NfcTrial) {
  const { db, gym, now, owner, origin } = context;
  const { station, windowMs } = trial;
  const simulation = trial.simulation && trial.printer && printSimulation(db, now, station, trial.printer);
  if (simulation) trial.simulation?.connect(simulation.report);
  const activate = tapActivationTrial(new Map([[station, gym]]), windowMs, () => +now());

  async function request(tokenHash: string, cookie?: string) {
    const received = +now();
    const member = await owner(cookie);
    const session = member?.deviceVerified ? 'verified' : member ? 'unverified' : 'anonymous';
    const address = { kind: 'POST' as const, station, gym, tokenHash };
    const start = activate({ ...address, session });
    if (!member?.deviceVerified) return 401;
    if (start !== 'waiting') return 409;

    const signal = AbortSignal.timeout(windowMs);
    const expired = new Promise<undefined>(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true }));
    const report = await Promise.race([trial.readContact(tokenHash, signal), expired]);
    if (!report || signal.aborted || report.tokenHash !== tokenHash || report.touchedAt > received) return 409;
    const confirmed = await owner(cookie);
    if (!confirmed?.deviceVerified || confirmed.userId !== member.userId) {
      activate({ ...address, session: 'anonymous' });
      return 401;
    }
    const { rows: [site] } = await db.query('SELECT id FROM gyms WHERE slug = $1', [gym]);
    if (!site || activate({ ...report, kind: 'contact' }) !== 'activated') return 409;
    const result = await issueNfcJob(db, { tokenHash, userId: member.userId, gymId: site.id, printer: trial.printer,
      bind: simulation && (id => simulation.bind(id, member.userId, trial.simulation?.verifiedEmails.get(member.userId))),
      issuedAt: now(), markers: trial.markers, dictionaryVersion: trial.dictionaryVersion }, trial.wasClaimed);
    return typeof result === 'string' ? status[result] : result;
  }

  server.post('/api/nfc/issue', {
    async onRequest({ headers }, reply) {
      reply.header('Cache-Control', 'no-store');
      const site = headers['sec-fetch-site'];
      if (headers.origin !== origin.origin || headers['x-checkin-action'] !== 'issue' ||
        (site !== undefined && site !== 'same-origin') || headers.purpose !== undefined || headers['sec-purpose'] !== undefined) {
        return reply.code(403).send();
      }
    },
    errorHandler(error, _, reply) {
      reply.code(error.statusCode && error.statusCode >= 400 && error.statusCode < 500 ? 400 : 500).send();
    },
  }, async ({ body, headers }, reply) => {
    if (typeof body !== 'string' || !/^[a-f0-9]{64}$/.test(body)) return reply.code(400).send();
    const tokenHash = createHash('sha256').update(body).digest('hex');
    const result = await request(tokenHash, headers.cookie);
    if (simulation && typeof result !== 'number') {
      reply.header('Location', guidance + '?jobId=' + result.jobId);
      if (result.outcome === 'duplicate') return reply.code(200).send();
    }
    return reply.code(typeof result === 'number' ? result : status[result.outcome]).send();
  });

  const paths = ['/api/nfc/print-status'];
  if (simulation) paths.push(guidance);
  for (const path of paths) server.get<{ Querystring: { jobId?: unknown } }>(path, {
    errorHandler(_, __, reply) { reply.code(500).send(); },
  }, async ({ headers, query }, reply) => {
    reply.header('Cache-Control', 'no-store');
    const member = await owner(headers.cookie);
    if (!member) return reply.code(401).send();
    const { jobId } = query;
    if (Object.keys(query).length !== 1 || typeof jobId !== 'string' || !uuidV7.test(jobId)) return reply.code(400).send();
    const result = await readPrintStatus(db, { jobId, userId: member.userId }, now, simulation?.readPrint ?? trial.readPrint);
    if (!result) return reply.code(404).send();
    if (path === guidance && result === 'printed') {
      const email = simulation?.email(jobId, member.userId);
      if (!email) return reply.code(500).send();
      return reply.send({ status: result, email });
    }
    return reply.send({ status: result });
  });
}
