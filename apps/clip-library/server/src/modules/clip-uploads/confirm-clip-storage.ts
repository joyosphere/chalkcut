import type { Pool } from 'pg';
import type { Part, StoredMarkerObject } from './contracts.js';
import { recordReceipt } from './record-receipt.js';

type Notice = { clipId: string; part: Part };
type Target = Readonly<Notice & { gym: string }>;
type StoredPart = Target & Omit<StoredMarkerObject, 'key'> & { immutableKey: string };
// Resolve the exact stored version, never a proposed key or a mutable alias.
// Return null without confirmation; reject on service failure.
export type LookupClipStorage = (target: Target) => Promise<StoredPart | null>;
type Options = { db: Pool; now: () => Date; lookup: LookupClipStorage };

export async function confirmClipStorage(
  { db, now, lookup }: Options, gym: string, { clipId, part }: Notice,
): Promise<'unconfirmed' | 'committed'> {
  const stored = await lookup({ gym, clipId, part });
  if (!stored || stored.gym !== gym || stored.clipId !== clipId || stored.part !== part) return 'unconfirmed';

  const { immutableKey: key, capturedAt, storedAt, markerId } = stored;
  // PostgreSQL text cannot store NUL, and UTF-8 encoding can replace lone surrogates.
  if (typeof key !== 'string' || !key.trim() || key.includes('\0') || Buffer.from(key).toString() !== key) {
    return 'unconfirmed';
  }
  if (markerId === null || !Number.isInteger(markerId) || markerId < 0 || markerId > 49) return 'unconfirmed';
  const received = now();
  if (!(capturedAt instanceof Date && capturedAt.getUTCFullYear() > 0 && storedAt instanceof Date
    && capturedAt <= storedAt && storedAt <= received)) return 'unconfirmed';

  await recordReceipt({ db, now: () => received }, clipId, part, { gym, key, capturedAt, storedAt, markerId });
  return 'committed';
}
