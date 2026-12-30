import type { IncomingMessage } from 'node:http';
import { deviceBearer, deviceTokenVerifier } from '../device-token.js';

type Binding = { stationId: string; gymId: string; printerId: string };

const fields = ['stationId', 'gymId', 'printerId', 'tokenHash'];
const uuidV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hex64 = /^[0-9a-f]{64}$/;

export function isTrialId(id: unknown): id is string {
  return typeof id === 'string' && uuidV7.test(id);
}

export function stationAuthorizer(current: () => unknown) {
  return (request: IncomingMessage): Binding | undefined => {
    const token = deviceBearer(request);
    if (!token || !hex64.test(token)) return undefined;
    try {
      return resolveBinding(current(), token);
    } catch {
      // Never reuse a previous binding or expose configuration errors to the caller.
      return undefined;
    }
  };
}

function resolveBinding(entries: unknown, token: string): Binding | undefined {
  if (!Array.isArray(entries)) return undefined;
  const stations = new Set<string>();
  const hashes = new Set<string>();
  let match: Binding | undefined;

  // A later entry can invalidate an earlier match.
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
    const keys = Object.keys(entry);
    if (keys.length !== fields.length || !fields.every(key => keys.includes(key))) return undefined;
    const { stationId, gymId, printerId, tokenHash } = entry;
    if (![stationId, gymId, printerId].every(isTrialId)) return undefined;
    if (typeof tokenHash !== 'string' || !hex64.test(tokenHash)) return undefined;
    if (stations.has(stationId) || hashes.has(tokenHash)) return undefined;
    stations.add(stationId);
    hashes.add(tokenHash);
    if (deviceTokenVerifier(tokenHash)(token)) match = { stationId, gymId, printerId };
  }
  return match;
}
