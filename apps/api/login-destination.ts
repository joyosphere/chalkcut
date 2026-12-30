// Both login modes accept a fixed word, never a return URL supplied by the browser.
export const destinations = {
  checkin: { next: '', done: '/gyms/theclimb-seongsu/checkin/sticker', canceled: '/gyms/theclimb-seongsu/checkin?error=access_denied' },
  clips: { next: 'clips', done: '/clips', canceled: '/clips?error=access_denied' },
} as const;

export function loginDestination(url: string) {
  const next = new URL(url, 'https://checkin.invalid').searchParams.getAll('next');
  if (next.length === 0) return destinations.checkin;
  if (next.length === 1 && next[0] === 'clips') return destinations.clips;
}
