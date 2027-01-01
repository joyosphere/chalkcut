import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, webkit, type Page } from 'playwright';
import { virtualStation } from './support/virtual-station.js';

test('two members share one station without automatic reprints', async t => {
  const station = await virtualStation(t);
  const phones: { page: Page; issue(): Promise<string>; verifyPosts(): void }[] = [];
  async function counts(issuances: number, jobs: number) {
    const { rows } = await station.db.query(`SELECT (SELECT count(*)::int FROM sticker_issuances) AS issuances,
      (SELECT count(*)::int FROM print_jobs) AS jobs`);
    assert.deepEqual(rows, [{ issuances, jobs }]);
  }
  for (const [member, engine] of [['A', webkit], ['B', chromium]] as const) {
    await t.test(engine.name() + ' requires a fresh tap after onsite login', async () => {
      const browser = await engine.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ ignoreHTTPSErrors: true, hasTouch: true, isMobile: true,
        viewport: { width: 390, height: 844 } });
      page.setDefaultTimeout(15_000);
      let posts = 0, expected = 0;
      const verifyPosts = () => assert.equal(posts, expected);
      page.on('request', r => { if (r.url() === station.origin + '/api/nfc/issue') posts++; });
      const heading = (name: string) => page.getByRole('heading', { name, exact: true }).waitFor();
      const first = station.tap(member);
      async function open(token: string, status: number) {
        expected++;
        const [response] = await Promise.all([
          page.waitForResponse(station.origin + '/api/nfc/issue'),
          page.goto(station.origin + '/?entrance=nfc#' + token, { waitUntil: 'commit' })
            .catch(() => assert.fail('NFC navigation failed')),
        ]);
        assert.equal(response.request().method(), 'POST');
        assert.equal(response.status(), status);
        const path = response.headers().location;
        if (status >= 400) assert.equal(path, undefined);
        else {
          assert.match(path, /^\/api\/nfc\/print-guidance\?jobId=[a-f0-9-]{36}$/);
          await page.waitForFunction(p => history.state?.path === p, path);
          assert.ok(page.url() === station.origin + '/?entrance=print');
          await heading('Printing your sticker…');
        }
        return path;
      }
      await open(first, 401);
      const onsite = station.origin + '/?entrance=station';
      const login = page.getByRole('button', { name: 'Sign in with Google' });
      await login.waitFor();
      assert.ok(page.url() === onsite);
      await counts(0, 0);
      await login.tap();
      await heading('Dev sign-in');
      const pickerUrl = station.origin + '/api/gyms/theclimb-seongsu/auth/dev?next=onsite';
      assert.ok(page.url() === pickerUrl);
      const cancel = member === 'A';
      await page.goto(onsite + '&error=' + (cancel ? 'access_denied' : 'login_failed'));
      const retry = page.getByRole('button', { name: cancel ? 'Continue with Google' : 'Try again with Google' });
      await retry.waitFor();
      assert.equal((await page.context().cookies()).length, 0);
      await counts(0, 0);
      await retry.tap();
      const picker = page.getByRole('link', { name: 'Sign in as member ' + member });
      await picker.waitFor();
      assert.ok(page.url() === pickerUrl);
      await picker.press('Enter');
      await heading('Tap again.');
      assert.ok(page.url() === onsite);
      await page.reload();
      await heading('Tap again.');
      verifyPosts();
      await counts(0, 0);
      await open(first, 409);
      await page.getByText('This tap is no longer valid.').waitFor();
      await counts(0, 0);
      phones.push({ page, verifyPosts, async issue() {
        const token = station.tap(member);
        const path = await open(token, 201);
        await open(token, 409);
        await page.getByText('This tap is no longer valid.').waitFor();
        assert.equal(await open(station.tap(member), 200), path);
        await page.reload();
        const polled = await page.waitForResponse(station.origin + path);
        assert.equal(polled.request().method(), 'GET');
        assert.deepEqual(await polled.json(), { status: 'pending' });
        await heading('Printing your sticker…');
        assert.deepEqual(await page.evaluate(() => history.state), { path });
        verifyPosts();
        return path;
      } });
    });
  }
  assert.equal(phones.length, 2);
  const [a, b] = phones;
  const first = await a.issue(), second = await b.issue();
  await counts(2, 2);
  async function denyOther(page: Page, other: string) {
    assert.deepEqual(await page.evaluate(async path => {
      const response = await fetch(path);
      return [response.status, await response.text()];
    }, other), [404, '']);
  }
  await denyOther(a.page, second);
  await denyOther(b.page, first);
  const { send, report, advance } = station;
  async function claim(path: string, subject: string) {
    const response = await send('/trial/claim');
    assert.equal(response.status, 200);
    const { jobId, markerBits } = JSON.parse(response.text);
    assert.equal(path, '/api/nfc/print-guidance?jobId=' + jobId);
    const { rows } = await station.db.query(`SELECT a.subject, i.marker_bits FROM print_jobs j
      JOIN sticker_issuances i ON i.id = j.issuance_id JOIN auth_identities a ON a.user_id = i.user_id
      WHERE j.id = $1`, [jobId]);
    assert.deepEqual(rows, [{ subject, marker_bits: markerBits }]);
    assert.equal((await send('/trial/attempt/' + jobId)).status, 204);
    assert.equal((await send('/trial/attempt/' + jobId)).status, 403);
    await report(jobId, 'start');
    return { jobId, markerBits };
  }
  const lost = await claim(first, 'member-a');
  advance(10_000);
  const status = await a.page.evaluate(async path => (await fetch(path)).json(), first);
  assert.deepEqual(status, { status: 'unknown' });
  await a.page.getByRole('heading', { name: 'Please ask the front desk for help.' }).waitFor();
  async function complete(page: Page, path: string, subject: string) {
    const job = await claim(path, subject);
    const at = advance(3);
    await report(job.jobId, { hvJobId: job.jobId, hvAt: at - 2, queriedAt: at - 1, errors: false, remaining: 0 });
    const actual = await page.evaluate(async url => (await fetch(url)).json(), path);
    assert.deepEqual(actual, { status: 'printed', email: subject + '@example.invalid' });
    await page.getByRole('heading', { name: 'You’re checked in.' }).waitFor();
    assert.equal(await page.locator('strong').innerText(), actual.email);
    assert.equal(await page.getByRole('link', { name: 'View clips' }).getAttribute('href'), '/clips');
    assert.ok(page.url() === station.origin + '/?entrance=print');
    await page.reload();
    await page.getByRole('heading', { name: 'Already checked in.' }).waitFor();
    return job;
  }
  const next = await complete(b.page, second, 'member-b');
  await denyOther(a.page, second);
  assert.notEqual(next.markerBits, lost.markerBits);
  assert.equal((await send('/trial/claim')).status, 204);
  await counts(2, 2);
  const third = await a.issue();
  const reprint = await complete(a.page, third, 'member-a');
  await denyOther(b.page, third);
  assert.notEqual(reprint.jobId, lost.jobId);
  assert.equal(reprint.markerBits, lost.markerBits);
  assert.equal((await send('/trial/claim')).status, 204);
  for (const phone of phones) phone.verifyPosts();
  await counts(2, 3);
});
