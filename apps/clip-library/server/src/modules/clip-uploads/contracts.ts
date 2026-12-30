export type Part = 'thumbnail' | 'original';
// storedAt is when storage was confirmed; the original's starts the 7-day retention.
export type StoredObject = { gym: string; sticker: string; capturedAt: Date; storedAt: Date; key: string };
// The authenticated gym and confirmed object never need a caller-supplied QR.
export type StoredMarkerObject = Omit<StoredObject, 'sticker' | 'capturedAt'> & {
  markerId: number | null; capturedAt: Date | null;
};
export type Registration = { verifiedMemberId: string | null; registeredAt: Date | null };
export type Sources = {
  // Return only confirmed storage for this clip and part, never a proposed upload key.
  storedObject(id: string, part: Part): StoredObject | undefined;
  // Server-verified member relation, not the historical free-text owner column.
  registration(gym: string, day: string, sticker: string): Registration | undefined;
};

export type Card = { id: string; thumbnail: string } & (
  { status: 'preparing' } | { status: 'ready'; original: string; originalStoredAt: Date }
);
