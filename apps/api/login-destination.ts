// Both login modes accept a fixed word, never a return URL supplied by the browser.
export const destinations = {
  checkin: { next: '', done: '/gyms/theclimb-seongsu/checkin/sticker', canceled: '/gyms/theclimb-seongsu/checkin?error=access_denied' },
  clips: { next: 'clips', done: '/clips', canceled: '/clips?error=access_denied' },
  home: { next: 'home', done: '/', canceled: '/?error=access_denied', failed: '/?error=login_failed' },
  poster: { next: 'poster', done: '/?entrance=poster', canceled: '/?entrance=poster&error=access_denied',
    failed: '/?entrance=poster&error=login_failed' },
} as const;

export function loginDestination(url: string) {
  const next = new URL(url, 'https://checkin.invalid').searchParams.getAll('next');
  if (next.length === 0) return destinations.checkin;
  if (next.length === 1 && next[0] === 'clips') return destinations.clips;
  if (next.length === 1 && next[0] === 'home') return destinations.home;
  if (next.length === 1 && next[0] === 'poster') return destinations.poster;
}
