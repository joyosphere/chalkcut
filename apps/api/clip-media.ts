import { once } from 'node:events';
import type { Readable } from 'node:stream';
import type { FastifyReply } from 'fastify';

export type ClipMediaUse = 'thumbnail' | 'playback' | 'download';
// The caller authorizes one object. Both byte offsets are inclusive.
export type ClipMedia = { size: number; read(start: number, end: number): Readable };

function interval(range: string | undefined, size: number) {
  if (range === undefined) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!match || size === 0) return;
  const [, first, last] = match;
  if (!first) {
    const suffix = Number(last);
    if (!Number.isSafeInteger(suffix) || !suffix) return;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  const end = last === '' ? size - 1 : Number(last);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return;
  if (start >= size || start > end) return;
  return { start, end: Math.min(end, size - 1) };
}

export async function sendClipMedia(
  reply: FastifyReply, use: ClipMediaUse, media: ClipMedia, stillAuthorized: () => Promise<boolean>,
) {
  // Fastify's automatic HEAD handler would replace the size with the empty body's length.
  reply.hijack();
  const res = reply.raw;
  if (res.destroyed) return;
  const { size } = media;
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Accept-Ranges', 'bytes');
  const fail = (status: 404 | 500 = 500) => {
    if (!res.destroyed) res.writeHead(status, { 'Content-Length': 0 }).end();
  };
  if (!Number.isSafeInteger(size) || size < 0) return fail();
  const head = reply.request.method === 'HEAD';
  const range = head ? undefined : reply.request.headers.range;
  const span = interval(range, size);
  if (!span) {
    res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Content-Length': 0 }).end();
    return;
  }
  const { start, end } = span;
  const length = end - start + 1;
  const success = () => res.writeHead(range === undefined ? 200 : 206, {
    'Content-Length': length,
    'Content-Type': use === 'thumbnail' ? 'image/jpeg' : 'video/mp4',
    ...(use === 'download' ? { 'Content-Disposition': 'attachment; filename="clip.mp4"' } : {}),
    ...(range === undefined ? {} : { 'Content-Range': `bytes ${start}-${end}/${size}` }),
  });
  if (head || !size) {
    success().end();
    return;
  }

  let source: Readable | undefined;
  try {
    source = media.read(start, end);
    // Catch errors even after iteration. read(0) exposes a pending EOF while drain pauses the iterator.
    const stopped = new AbortController();
    const cancelDrain = () => stopped.abort();
    source.on('error', cancelDrain).once('end', cancelDrain).once('close', cancelDrain);
    source.on('readable', () => { if (source?.readableLength === 0) source.read(0); });
    const signal = AbortSignal.any([reply.request.raw.signal, stopped.signal]);
    res.once('close', () => source?.destroy());
    let remaining = length;
    for await (const chunk of source.iterator({ destroyOnReturn: false })) {
      const count = Buffer.byteLength(chunk);
      if (!count) continue;
      if (count > remaining) throw new Error('Excess media bytes');
      if (!res.headersSent) {
        if (!await stillAuthorized()) return fail(404);
        if (res.destroyed) return;
        // destroy() marks the stream before async cleanup emits error or close.
        if (source.errored) return fail();
        const complete = source.readableEnded && count === remaining;
        if (!complete && (source.destroyed || stopped.signal.aborted)) return fail();
        success();
      }
      remaining -= count;
      if (!remaining) return void res.end(chunk);
      if (!res.write(chunk)) await once(res, 'drain', { signal });
    }
    throw new Error('Incomplete media');
  } catch {
    // Never pass a storage error to the HTTP serializer, even before the first byte.
    if (res.headersSent) res.destroy();
    else fail();
  } finally {
    source?.destroy();
  }
}
