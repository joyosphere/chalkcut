import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium, webkit, type Page } from 'playwright';
import { memberClips } from './fixtures/member-clips.js';
import { virtualStation } from './support/virtual-station.js';

test('member trial shares a station and clip library', async t => {
  const samples = new Map<string, Buffer>();
  const station = await virtualStation(t, 'member_trial_test', samples);
  const { origin, db } = station;
  const auth = origin + '/api/gyms/theclimb-seongsu/auth/dev';
  const phones: Page[] = [];
  let posts = 0;
  for (const [member, engine] of [['A', webkit], ['B', chromium]] as const) {
    const browser = await engine.launch();
    t.after(() => browser.close());
    for (const [next, path, name] of [
      ['home', '/', 'Welcome.'], ['poster', '/?entrance=poster', 'Tap here.'],
      ['onsite', '/?entrance=station', 'Tap again.'], ['clips', '/clips', 'No clips yet.'],
    ]) {
      await t.test(engine.name() + ' verifies the device without printing at ' + next, async () => {
        const page = await browser.newPage({ ignoreHTTPSErrors: true, hasTouch: true, isMobile: true,
          viewport: { width: 390, height: 844 } });
        page.setDefaultTimeout(15_000);
        page.on('request', r => { if (r.url() === origin + '/api/nfc/issue') posts++; });
        const rejected = await page.request.get(auth + '?next=unknown&member=a', { maxRedirects: 0 });
        assert.equal(rejected.status(), 400);
        await page.goto(origin + path);
        await page.getByRole('button', { name: 'Sign in with Google' }).tap();
        const picker = page.getByRole('link', { name: 'Sign in as member ' + member });
        await picker.waitFor();
        assert.ok(page.url() === auth + '?next=' + next);
        assert.equal((await page.context().cookies()).length, 0);
        await picker.press('Enter');
        await page.getByRole('heading', { name, exact: true }).waitFor();
        assert.ok(page.url() === origin + path);
        assert.equal(posts, 0);
        assert.equal((await db.query('SELECT id FROM print_jobs')).rowCount, 0);
        const cookies = await page.context().cookies();
        assert.deepEqual(cookies.map(c => c.name).sort(), ['__Host-checkin-device', '__Host-checkin-session']);
        if (next === 'poster') phones.push(page);
        else await page.close();
      });
    }
  }
  await t.test('View clips opens only the checked-in member’s library on the station clock', async () => {
    const [a, b] = phones;
    const [issued] = await Promise.all([
      a.waitForResponse(origin + '/api/nfc/issue'),
      a.goto(origin + '/?entrance=nfc#' + station.tap('A'), { waitUntil: 'commit' })
        .catch(() => assert.fail('NFC navigation failed')),
    ]);
    assert.equal(issued.status(), 201);
    await a.getByRole('heading', { name: 'Printing your sticker…' }).waitFor();
    const { jobId } = JSON.parse((await station.send('/trial/claim')).text);
    assert.equal((await station.send('/trial/attempt/' + jobId)).status, 204);
    await station.report(jobId, 'start');
    const at = station.advance(3);
    await station.report(jobId, { hvJobId: jobId, hvAt: at - 2, queriedAt: at - 1, errors: false, remaining: 0 });
    await a.getByRole('heading', { name: 'You’re checked in.' }).waitFor();
    assert.ok(a.url() === origin + '/?entrance=print');
    const { rows: [user] } = await db.query(
      "SELECT user_id FROM auth_identities WHERE issuer = 'urn:chalkcut:dev-login' AND subject = 'member-a'");
    const { clip, part } = memberClips(db, user.user_id, at);
    const jpeg = await a.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]);
    samples.set('private/trial/thumbnail', Buffer.from(jpeg, 'base64'));
    samples.set('private/trial/original', await readFile(new URL(import.meta.resolve('@chalkcut/clip-library/local/clip-test-pattern.mp4'))));
    await clip('trial');
    await part('trial', 'thumbnail');
    await part('trial', 'original');
    const [list] = await Promise.all([
      a.waitForResponse(origin + '/api/clips'),
      a.getByRole('link', { name: 'View clips' }).tap(),
    ]);
    assert.ok(a.url() === origin + '/clips');
    assert.equal(list.status(), 200);
    assert.deepEqual((await list.json()).clips.map((row: { id: string }) => row.id), ['trial']);
    await b.goto(origin + '/clips');
    await b.getByRole('heading', { name: 'No clips yet.' }).waitFor();
    assert.deepEqual(await (await b.request.get(origin + '/api/clips')).json(), { clips: [] });
    assert.equal(posts, 1);
    assert.equal(list.headers().date, new Date(at).toUTCString());
    await a.getByRole('button', { name: /Play clip/ }).waitFor();
  });
  await t.test('only the owner can load the thumbnail, play and save an unexpired clip', async () => {
    const [a, b] = phones;
    const uses = ['thumbnail', 'playback', 'download'];
    const media = (use: string) => origin + '/api/clips/media?use=' + use + '&id=trial';
    for (const use of uses) {
      assert.equal((await b.request.get(media(use))).status(), 404);
      const res = await a.request.get(media(use));
      assert.equal(res.status(), 200);
      assert.equal(res.headers().date, new Date(station.advance(0)).toUTCString());
      assert.ok((await res.body()).equals(samples.get('private/trial/' + (use === 'thumbnail' ? use : 'original'))!));
    }
    await a.getByRole('button', { name: /Play clip/ }).locator('img').evaluate(image => (image as HTMLImageElement).decode());
    station.advance(168 * 3600_000);
    assert.deepEqual(await (await a.request.get(origin + '/api/clips')).json(), { clips: [] });
    for (const use of uses) assert.equal((await a.request.get(media(use))).status(), 404);
    assert.equal((await db.query('SELECT id FROM print_jobs')).rowCount, 1);
  });
});
