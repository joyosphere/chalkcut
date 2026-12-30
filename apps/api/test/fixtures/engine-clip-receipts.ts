import type { LookupClipStorage } from '@chalkcut/clip-library/server/confirm-clip-storage';

export const gym = 'theclimb-seongsu';
export const notice = { clipId: '6d181449-2780-46ca-b197-b81480cca157', part: 'thumbnail' };
export const capturedAt = new Date('2026-12-18T05:00:00Z');
export function evidenceAt(now: () => Date) {
  return (target: Parameters<LookupClipStorage>[0]) => ({
    ...target, immutableKey: `private/${target.clipId}${target.part}`, capturedAt, storedAt: now(), markerId: 0,
  });
}
