import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { renderStickerZpl } from './render-sticker-zpl.js';

type Station = { token: string; queue: string; modelConfirmed: boolean; confirmedStock: string };
type Job = { gym: string; requestId: string };
type Loopback = {
  port: number;
  run: (file: string, args: string[], options: SpawnSyncOptions) => { status: number | null; error?: Error };
};
type IssueFailure = 'rejected' | 'unauthorized' | 'conflict' | 'exhausted' | 'unavailable' | 'invalid_response';
type QueueOutcome = IssueFailure | 'not_ready' | 'storage_failed' | 'uncertain' | 'queued';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isSingleLabel(bytes: Buffer) {
  // Latin-1 preserves every byte, including a BOM or a high bit on an ASCII command.
  const zpl = bytes.toString('latin1');
  const qrCode = /\^FDMA,([0-9a-f]{32})\^FS/.exec(zpl)?.[1];
  if (!qrCode) return false;
  for (let markerId = 0; markerId < 50; markerId++) {
    if (zpl === renderStickerZpl({ markerId, qrCode })) return true;
  }
  return false;
}

async function requestLabel(origin: string, token: string, job: Job, onEmptyRefusal?: () => void):
  Promise<Buffer | IssueFailure> {
  try {
    // fetch can retry a 421 even with redirects disabled. Only accept the first response.
    const transport = origin.startsWith('https:') ? https : http;
    const body = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = transport.request(`${origin}/api/device/sticker-labels`, {
        method: 'POST', signal: AbortSignal.timeout(5000), agent: false, joinDuplicateHeaders: true,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Accept-Encoding': 'identity' },
      }, resolve);
      request.on('error', reject);
      // A 101 upgrade can close the request without a response or error event.
      request.once('close', reject);
      request.end(JSON.stringify(job));
    });
    const status = body.statusCode ?? 0;
    const plain = /^text\/plain(?:;\s*charset=utf-8)?$/i.test(body.headers['content-type'] ?? '');
    const encoding = body.headers['content-encoding'] ?? 'identity';
    if ([400, 401, 404, 409, 422].includes(status)) {
      let empty = true;
      try {
        for await (const chunk of body) if (chunk.length) { empty = false; break; }
      } catch { empty = false; }
      const definitive = empty && body.complete;
      if (definitive) onEmptyRefusal?.();
      if (status === 400 || status === 404) return definitive ? 'rejected' : 'invalid_response';
    }
    if (status !== 200 || !plain || encoding !== 'identity') {
      body.destroy();
      if (status === 401) return 'unauthorized';
      if (status === 409) return 'conflict';
      if (status === 422) return 'exhausted';
      return status >= 500 ? 'unavailable' : 'invalid_response';
    }

    const bytes = Buffer.alloc(32 * 1024);
    let size = 0;
    for await (const chunk of body) {
      if (size + chunk.length > bytes.length) return 'invalid_response';
      bytes.set(chunk, size);
      size += chunk.length;
    }
    const input = bytes.subarray(0, size);
    return isSingleLabel(input) ? input : 'invalid_response';
  } catch { return 'unavailable'; }
}

export async function queueSticker(
  { token, queue, modelConfirmed, confirmedStock }: Station, { gym, requestId }: Job,
  saveBeforeSend: () => Promise<boolean>, test?: Loopback, onEmptyRefusal?: () => void,
): Promise<QueueOutcome> {
  if (gym !== 'theclimb-seongsu' || typeof requestId !== 'string' || !uuid.test(requestId) ||
      modelConfirmed !== true || confirmedStock !== '100x60mm@8dots/mm' ||
      typeof queue !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,126}$/.test(queue) ||
      typeof token !== 'string' || !/^[^\s,]+$/.test(token)) return 'not_ready';

  if (test && (!Number.isInteger(test.port) || test.port < 1 || test.port > 65535)) return 'not_ready';
  const origin = test ? `http://127.0.0.1:${test.port}` : 'https://chalkcut.ddev.kim';
  const input = await requestLabel(origin, token, { gym, requestId }, onEmptyRefusal);
  if (typeof input === 'string') return input;

  // The caller must durably mark this request uncertain before the irreversible handoff.
  try {
    if (await saveBeforeSend() !== true) return 'storage_failed';
  } catch { return 'storage_failed'; }

  try {
    const run = test ? test.run : spawnSync;
    const result = run('/usr/bin/lp', ['-h', 'localhost', '-d', queue, '-n', '1', '-o', 'raw', '-'], {
      input, env: {}, shell: false, timeout: 5000, killSignal: 'SIGKILL', stdio: ['pipe', 'ignore', 'ignore'],
    });
    return !result.error && result.status === 0 ? 'queued' : 'uncertain';
  } catch { return 'uncertain'; }
}
