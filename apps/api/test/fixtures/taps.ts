export const stations = new Map([['gate', 'north'], ['desk', 'north'], ['wall', 'south']]);
export const first = { station: 'gate', gym: 'north', tokenHash: 'a'.repeat(64) };
export const second = { ...first, tokenHash: 'b'.repeat(64) };
export const contact = { ...first, kind: 'contact', evidence: 'confirmed', touchedAt: 1000 } as const;
export const post = { ...first, kind: 'POST', session: 'verified' } as const;
