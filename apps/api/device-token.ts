import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export function deviceBearer(request: IncomingMessage) {
  // Node's normalized authorization field can hide a second credential.
  const fields = request.headersDistinct.authorization;
  if (fields?.length !== 1) return undefined;
  return /^Bearer ([^\s,]+)$/i.exec(fields[0])?.[1];
}

export function deviceTokenVerifier(digest: string) {
  const expected = Buffer.from(digest, 'hex');
  return (token: string) => timingSafeEqual(createHash('sha256').update(token).digest(), expected);
}
