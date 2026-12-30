import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { recordReceipt } from '@chalkcut/clip-library/server/record-receipt';
import type { Pool } from 'pg';
import type { Page } from 'playwright';
import { confirmSample } from '../demo.js';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const media = (page: Page, id: string, use: string) =>
  new URL(`/api/clips/media?use=${use}&id=${id}`, page.url()).href;
const cards = (page: Page) => page.locator('section button');
const privateView = 'section img, video, footer, dialog, [aria-pressed]';

async function denied(page: Page, id: string, status: 401 | 404, uses = ['thumbnail', 'playback', 'download']) {
  for (const use of uses) {
    const headers = use === 'playback' ? { range: 'bytes=0-15' } : undefined;
    const response = await page.request.get(media(page, id, use), { headers });
    assert.deepEqual([response.status(), (await response.body()).length], [status, 0], use);
  }
}

async function expire(db: Pool, id: string) {
  // Move both times together: an impossible storage order would also deny access.
  await db.query("UPDATE clips SET captured_at = captured_at - interval '8 days' WHERE id = $1", [id]);
  await db.query("UPDATE clip_objects SET stored_at = stored_at - interval '8 days' WHERE clip_id = $1", [id]);
}

async function play(page: Page, id: string) {
  await cards(page).first().click();
  const player = page.getByRole('dialog', { name: 'Clip player' });
  await player.locator('video').waitFor();
  await page.waitForFunction(() => (document.querySelector('video')?.currentTime ?? 0) > 0);
  assert.deepEqual(await player.locator('video').evaluate((v: HTMLVideoElement) =>
    [v.currentSrc, v.videoWidth, v.muted, v.error]), [media(page, id, 'playback'), 240, true, null]);
}

async function share(page: Page, first: string, second: string) {
  const files = await page.evaluateHandle(() => {
    const batches: File[][] = [];
    Object.defineProperties(navigator, {
      canShare: { value: () => true },
      share: { value: async ({ files = [] }: ShareData) => {
        batches.push(files);
        if (batches.length === 2) throw new DOMException('Canceled', 'AbortError');
      } },
    });
    return batches;
  });
  const size = (await stat(new URL(import.meta.resolve('@chalkcut/clip-library/local/clip-test-pattern.mp4')))).size;
  const downloads: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).searchParams.get('use') === 'download') downloads.push(request.url());
  });
  const download = button(page, 'Download').and(page.locator('[aria-busy=false]'));
  const send = async (counts: number[]) => {
    await download.click();
    assert.deepEqual(await files.evaluate(batches => batches.map(batch => batch.map(f => [f.type, f.size]))),
      counts.map(n => Array.from({ length: n }, () => ['video/mp4', size])));
    assert.equal(await page.getByText(/saved|complete|success/i).count(), 0);
  };
  await button(page, 'Select').click();
  await cards(page).first().click();
  await send([1]);
  assert.deepEqual(downloads, [media(page, first, 'download')]);
  await button(page, 'Select all').click();
  await send([1, 2]);
  assert.deepEqual(downloads, [media(page, first, 'download'), media(page, second, 'download')]);
  const canceled = page.getByRole('dialog', { name: 'Download canceled' });
  assert.ok(await canceled.getByText('Your selection is unchanged.').isVisible());
  await button(page, 'Back to selection').click();
  assert.equal(await page.locator('button[aria-pressed=true]').count(), 2);
  await send([1, 2, 2]);
}

async function refresh(db: Pool, page: Page, sticker: string, first: string) {
  const id = randomUUID(), capturedAt = new Date();
  async function receive(part: 'thumbnail' | 'original') {
    const key = await confirmSample(id, part);
    await recordReceipt({ db, now: () => new Date() }, id, part, {
      gym: 'theclimb-seongsu', sticker, capturedAt, key, storedAt: new Date(),
    });
  }
  const list = new URL('/api/clips', page.url()).href;
  let polls = 0;
  page.on('request', request => { if (request.url() === list) polls++; });
  async function next(status: string, previous: number) {
    await page.clock.fastForward(4999);
    assert.equal(polls, previous);
    const [response] = await Promise.all([page.waitForResponse(list), page.clock.fastForward(1)]);
    const { clips } = await response.json();
    assert.deepEqual(clips.map((clip: { id: string; status: string }) => [clip.id, clip.status]),
      [[id, status], [first, 'ready']]);
  }
  await receive('thumbnail');
  // Delay one real request so measuring five seconds from its start would poll too early.
  await page.route(list, async route => {
    await page.clock.fastForward(1000);
    await route.continue();
  }, { times: 1 });
  await next('preparing', 0);
  const card = cards(page).first();
  await page.getByText('Preparing', { exact: true }).waitFor();
  assert.ok(await card.isDisabled());
  assert.equal(await card.locator('img').evaluate((img: HTMLImageElement) =>
    img.decode().then(() => img.currentSrc, () => null)), media(page, id, 'thumbnail'));
  const original = await card.evaluateHandle(node => node);
  await denied(page, id, 404, ['playback', 'download']);
  await button(page, 'Select').click();
  await button(page, 'Select all').click();
  assert.equal(await page.locator('button[aria-pressed=true]').count(), 1);
  await receive('original');
  await next('ready', 1);
  await page.getByText('Preparing', { exact: true }).waitFor({ state: 'detached' });
  assert.ok(await card.evaluate((node, before) => node === before, original));
  assert.equal(await card.getAttribute('aria-pressed'), 'false');
  assert.equal(await cards(page).last().getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await cards(page).locator('img').evaluateAll((images: HTMLImageElement[]) => images.map(img => img.src)),
    [id, first].map(value => media(page, value, 'thumbnail')));
  await button(page, 'Done').click();
  return id;
}

export async function memberClips(db: Pool, [a, b]: Page[], otherDevice: Page,
  [own, other]: { id: string; code: string }[]) {
  await denied(a, other.id, 404);
  await denied(b, own.id, 404);
  const latest = await refresh(db, a, own.code, own.id);
  await denied(b, latest, 404);
  await play(a, latest);
  await button(a, 'Close clip player').click();
  await share(a, latest, own.id);

  await a.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  assert.equal(await a.locator(privateView).count(), 0);
  await expire(db, latest);
  await denied(a, latest, 404);
  const [session, list] = await Promise.all([
    a.waitForResponse('**/api/session'), a.waitForResponse('**/api/clips'),
    a.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))),
  ]);
  assert.equal(session.status(), 204);
  assert.deepEqual((await list.json()).clips.map((c: { id: string }) => c.id), [own.id]);
  await button(a, 'Select').click();
  assert.equal(await cards(a).count(), 1);
  assert.equal(await cards(a).getAttribute('aria-pressed'), 'false');
  const [fresh] = await Promise.all([a.waitForResponse(media(a, own.id, 'download')), cards(a).click()]);
  assert.equal(fresh.status(), 200);
  await a.locator('footer button[aria-busy=false]').waitFor();

  const cookies = await a.context().cookies();
  const [logout] = await Promise.all([a.waitForResponse('**/api/session/logout'), button(a, 'Sign out').click()]);
  assert.equal(logout.status(), 204);
  await button(a, 'Sign in with Google').waitFor();
  assert.equal(await a.locator(privateView).count(), 0);
  await a.context().addCookies(cookies);
  assert.equal((await a.request.get(new URL('/api/clips', a.url()).href)).status(), 401);
  await denied(a, own.id, 401);
  assert.equal((await otherDevice.request.get(media(otherDevice, own.id, 'download'))).status(), 200);
  await play(b, other.id);
  await expire(db, other.id);
  await b.clock.fastForward(5000);
  await b.getByRole('dialog', { name: 'Clip no longer available' }).waitFor();
  assert.equal(await b.locator('section img, video').count(), 0);
  await denied(b, other.id, 404);
}
