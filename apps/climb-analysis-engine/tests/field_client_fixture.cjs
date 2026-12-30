// Run the shipped scripts in a synthetic DOM. No browser, sockets or media codecs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Element extends EventTarget {
  constructor() {
    super();
    this.dataset = {};
    this.attrs = {};
    this.style = {setProperty() {}};
    const classes = new Set();
    this.classList = {toggle: (key, on) => on ? classes.add(key) : classes.delete(key), contains: key => classes.has(key)};
    this.children = [];
    this.value = '';
  }
  setAttribute(key, value) { this.attrs[key] = value; }
  removeAttribute(key) { delete this[key]; }
  // Like the DOM, inserting an attached node moves it: it is detached first, which drops focus.
  remove() {
    if (!this.parentElement) return;
    Element.detached.push(this);
    this.parentElement.children = this.parentElement.children.filter(node => node !== this);
    this.parentElement = null;
  }
  append(...children) { for (const child of children) this.insertBefore(child, null); }
  insertBefore(node, ref) {
    if (node === ref) return node; // A browser leaves the node where it is.
    if (ref && !this.children.includes(ref)) throw new Error('NotFoundError: the reference node is not a child');
    Element.prototype.remove.call(node); // Options are plain objects, not fixture elements.
    if (ref) this.children.splice(this.children.indexOf(ref), 0, node); else this.children.push(node);
    node.parentElement = this;
    return node;
  }
  get nextElementSibling() {
    const siblings = this.parentElement?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  replaceChildren(...children) { for (const child of [...this.children]) Element.prototype.remove.call(child); this.append(...children); if (this.id === 'camera-select') this.value = children[0]?.value ?? ''; }
  get selectedOptions() { return this.children.filter(option => option.value === this.value); }
}
Element.detached = [];

const device = {id: 2, label: 'Fixture camera'};
function fixture(app, online = true, devices = [device], {firstFrame, imports = [], syntheticPicker = false} = {}) {
  const html = fs.readFileSync(path.join(__dirname, '../studio/static/index.html'), 'utf8');
  const ui = Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) =>
    [id, Object.assign(new Element(), {id})]));
  if (syntheticPicker) ui['video-input'] = Object.assign(new Element(), {id: 'video-input'});
  ui['live-stage'].append(ui['live-image'], ui['live-empty'], ui['live-hud']);
  ui.filmstrip.append(ui['strip-empty']); // As in index.html, the empty note is the strip's first child.
  const video = Object.assign(ui['replay-video'], {
    paused: true, currentTime: 0, duration: 12,
    pause() { this.paused = true; },
    async play() { this.paused = false; },
    load() { this.currentTime = 0; },
  });
  ui['replay-toggle'].querySelector = () => new Element();
  const document = Object.assign(new EventTarget(), {
    querySelectorAll: selector => selector === '[id]' ? Object.values(ui) : [],
    createElement: () => new Element(), createDocumentFragment: () => new Element(),
  });
  const location = new URL('http://studio.invalid/');
  const clip = {id: 'sample', name: 'Fixture climb', clean: '/clean.mp4', overlay: '/overlay.mp4', duration: 12};
  const secondClip = {...clip, id: 'selected', name: 'Selected climb', clean: '/selected-clean.mp4', overlay: '/selected-overlay.mp4'};
  const state = {online, devices, starts: [], session: 'first', status: 'running', clips: [clip, secondClip], imports};
  const calls = [], revoked = [];
  let sequence = 0;
  async function fetch(url, options) {
    calls.push(options.method === 'POST' ? 'POST ' + url : url);
    if (options.method === 'POST' && url === '/api/live/start') state.starts.push(JSON.parse(options.body).device);
    if (options.method === 'POST' && ['/api/live/start', '/api/live/stop'].includes(url))
      return {ok: state.online, json: () => ({})};
    assert.equal(options.method ?? 'GET', 'GET');
    if (url === '/api/cameras') {
      const cameras = await state.devices;
      return {ok: cameras !== null, json: () => ({cameras})};
    }
    if (url === '/api/status') return {ok: state.online, json: () => state.online
      ? {clips: state.clips, imports: state.imports, live: {status: state.status, seq: 1, detail: state.detail, lastDecision: state.lastDecision, session: state.session}}
      : {error: 'Synthetic outage'}};
    if (url === '/api/live.jpg') {
      const frame = ++sequence;
      if (frame === 1 && firstFrame) await firstFrame;
      options.signal?.throwIfAborted();
      return {status: 200, blob: async () => 'fixture-' + frame,
        headers: new Map([['X-Camera-Session', state.session], ['X-Frame-Sequence', String(frame)],
          ['ETag', `"${state.session}-${frame}"`]])};
    }
    throw new Error('Unexpected fixture request: ' + url);
  }
  class FixtureURL extends URL {
    static createObjectURL(frame) { return 'blob:' + frame; }
    static revokeObjectURL(url) { revoked.push(url); }
  }
  class XMLHttpRequest extends EventTarget {
    upload = new EventTarget();
    open(method, url) { calls.push(method + ' ' + url); }
    setRequestHeader() {}
    send() {
      setImmediate(async () => {
        await state.holdUpload; // A scenario may delay the upload response.
        Object.assign(this, {status: 202, responseText: JSON.stringify({id: state.uploadId})});
        this.dispatchEvent(new Event('load'));
      });
    }
  }
  const timers = new Map();
  function setTimeout(fn, delay) { const id = Symbol(); timers.set(id, {fn, delay}); return id; }
  const sandbox = vm.createContext({document, window: new EventTarget(), location, URL: FixtureURL, XMLHttpRequest,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, // No playback clock advances in this fixture.
    Option: class { constructor(text, value) { Object.assign(this, {text, textContent: text, value}); } },
    Image: class { async decode() {} }, fetch, AbortController, setTimeout, clearTimeout: id => timers.delete(id)});
  const run = file => vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox, {filename: file});
  run(path.join(__dirname, '../studio/static/review-timeline.js'));
  if (fs.existsSync(app)) run(app); // A missing script leaves the shell inert.
  async function tick(delay = 750) {
    const scheduled = [...timers].find(([, t]) => t.delay === delay);
    assert.ok(scheduled, `a ${delay} ms timer must be scheduled`);
    timers.delete(scheduled[0]);
    await scheduled[1].fn();
    await new Promise(setImmediate);
  }
  return {ui, video, document, calls, revoked, state, tick};
}

async function fire(element, type) {
  element.dispatchEvent(new Event(type));
  await new Promise(setImmediate);
}

async function blockedFileEvents() {
  const {ui, calls, document} = fixture(process.argv[2]);
  const files = [{name: 'synthetic.mp4', type: 'video/mp4'}];
  await new Promise(setImmediate);
  if (ui['video-input']) {
    ui['video-input'].files = files;
    await fire(ui['video-input'], 'change');
  }
  const selection = calls.filter(call => call === 'POST /api/import').length;
  for (const type of ['dragover', 'drop']) {
    const event = Object.assign(new Event(type, {cancelable: true}), {dataTransfer: {types: ['Files'], files}});
    document.dispatchEvent(event);
    assert.ok(event.defaultPrevented, type);
  }
  await new Promise(setImmediate);
  assert.equal(calls.filter(call => call === 'POST /api/import').length - selection, 0, 'drop must not upload');
  assert.equal(selection, 0, 'selection must not upload');
  assert.equal(ui.jobs.children.length, 0);
}

async function coldRecovery(empty) {
  const {ui, calls, state, tick} = fixture(process.argv[2], false, empty ? [] : null);
  await new Promise(setImmediate);
  assert.equal(ui['camera-select'].selectedOptions[0].text, empty ? 'No camera found' : 'Camera lookup unavailable');
  assert.equal(ui['connection-text'].textContent, 'Engine offline');
  Object.assign(state, {online: true, status: 'stopped', devices: empty ? [] : [device]});
  await tick(); await tick();
  assert.equal(ui['camera-start'].disabled, empty, 'cold recovery: Start availability');
  assert.equal(ui['camera-select'].value, empty ? '' : '2');
  assert.equal(calls.filter(url => url === '/api/cameras').length, empty ? 1 : 2);
  if (!empty) await fire(ui['camera-form'], 'submit');
  assert.equal(calls.filter(url => url === 'POST /api/live/start').length, empty ? 0 : 1);
}

async function staleLookup(oldDevices) {
  let finish;
  const first = new Promise(resolve => { finish = resolve; });
  const {ui, calls, state, tick} = fixture(process.argv[2], false, first);
  await new Promise(setImmediate);
  assert.equal(ui['camera-refresh'].disabled, false);
  state.devices = null;
  await fire(ui['camera-refresh'], 'click');
  assert.equal(ui['camera-select'].selectedOptions[0].text, 'Camera lookup unavailable');
  Object.assign(state, {online: true, status: 'stopped', devices: [device]});
  await tick();
  assert.equal(ui['camera-select'].value, '2');
  const before = calls.length;
  finish(oldDevices);
  await new Promise(setImmediate);
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(calls.slice(before), Array(5).fill('/api/status'));
  assert.equal(ui['camera-select'].value, '2', 'an older lookup must not replace the recovered camera');
  assert.equal(ui['camera-start'].disabled, false);
  await fire(ui['camera-form'], 'submit');
  assert.deepEqual(state.starts, ['2']);
}

async function check() {
  const {ui, video, calls, revoked, state, tick} = fixture(process.argv[2]);
  await new Promise(setImmediate);
  assert.ok(calls.includes('/api/status'), 'boot must request engine status');
  assert.equal(ui['camera-select'].selectedOptions[0]?.text, 'Fixture camera');
  assert.equal(ui['connection-text'].textContent, 'Engine connected');
  assert.equal(ui['clip-name'].textContent, 'Fixture climb');

  ui.filmstrip.children.find(tile => tile.attrs['aria-label']?.startsWith('Selected climb,')).dispatchEvent(new Event('click'));
  const preview = ui['live-image'];
  const start = ui['camera-start'], stop = ui['camera-stop'], badge = ui['live-status'];
  function connected(running) {
    assert.equal(ui['connection-text'].textContent, 'Engine connected');
    assert.equal(badge.textContent, running ? 'LIVE' : 'CAMERA OFF');
    assert.equal(badge.classList.contains('is-live'), running);
    assert.deepEqual([start.hidden, stop.hidden], [running, !running]);
    assert.equal((running ? stop : start).disabled, false);
  }
  connected(true);
  assert.equal(preview.src, 'blob:fixture-1');
  assert.equal(preview.hidden, false);
  const metadata = () => video.dispatchEvent(new Event('loadedmetadata'));
  function version(mode) {
    assert.equal(ui['clip-name'].textContent, 'Selected climb');
    assert.equal(video.src, 'http://studio.invalid/selected-' + mode + '.mp4');
    assert.equal(ui['open-video'].href, video.src);
    for (const name of ['clean', 'overlay'])
      assert.equal(ui['view-' + name].attrs['aria-pressed'], String(name === mode));
  }
  metadata();
  version('overlay'); // Both URLs are present: overlay, not original, is the default.
  video.currentTime = 4.25;
  await video.play();
  function switchTo(mode) {
    assert.equal(ui['view-' + mode].disabled, false);
    ui['view-' + mode].dispatchEvent(new Event('click'));
    metadata();
    version(mode);
    assert.equal(video.currentTime, 4.25);
    assert.equal(video.paused, false);
  }
  switchTo('clean');
  assert.equal(preview.src, 'blob:fixture-1');

  async function outage(mode) {
    state.online = false;
    const before = calls.length;
    await tick();
    await fire(ui['camera-form'], 'submit');
    await fire(stop, 'click');
    assert.equal(ui['connection-text'].textContent, 'Engine offline');
    assert.equal(badge.textContent, 'UNKNOWN');
    assert.equal(badge.classList.contains('is-live'), false);
    assert.equal(ui['live-empty-title'].textContent, 'Camera status unknown.');
    assert.deepEqual([start.disabled, stop.disabled], [true, true]);
    assert.deepEqual(calls.slice(before), ['/api/status']);
    assert.equal(preview.src, undefined);
    assert.equal(preview.hidden, true);
    assert.equal(ui['live-hud'].hidden, true);
    assert.deepEqual(revoked, ['blob:fixture-1']);
    version(mode);
    assert.equal(video.currentTime, 4.25);
    assert.equal(video.paused, false);
  }
  for (let i = 0; i < 2; i++) await outage('clean');
  state.devices = null;
  await fire(ui['camera-refresh'], 'click');
  assert.equal(ui['camera-select'].value, '');
  state.devices = [device];
  switchTo('overlay');
  assert.equal(preview.src, undefined);

  state.online = true;
  state.status = 'stopped';
  await tick();
  connected(false);
  assert.equal(preview.src, undefined);
  await fire(ui['camera-form'], 'submit');
  assert.equal(calls.filter(url => url === 'POST /api/live/start').length, 1);
  for (let i = 0; i < 2; i++) await outage('overlay');

  state.online = true;
  state.status = 'running';
  state.session = 'second';
  await tick();
  connected(true);
  assert.equal(preview.hidden, false);
  assert.equal(preview.src, 'blob:fixture-2');
  version('overlay');
  assert.equal(video.currentTime, 4.25);
  assert.equal(video.paused, false);
  await fire(stop, 'click');
  assert.equal(calls.filter(url => url === 'POST /api/live/stop').length, 1);
  assert.deepEqual([...new Set(calls)].sort(), ['/api/cameras', '/api/live.jpg', '/api/status', 'POST /api/live/start', 'POST /api/live/stop']);
}
async function previewWhileReviewing() {
  const imports = [{id: 'pending', name: 'Unfinished climb', status: 'processing'}];
  let deliver;
  const firstFrame = new Promise(resolve => { deliver = resolve; });
  const {ui, video, calls, tick} = fixture(process.argv[2], true, [device], {firstFrame, imports});
  await new Promise(setImmediate);
  assert.equal(ui['live-status'].textContent, 'LIVE');
  assert.ok(calls.includes('/api/live.jpg'));
  const strip = () => ui.filmstrip.children.filter(node => node !== ui['strip-empty']);
  const tile = strip()[1];
  assert.ok(!tile.disabled, 'clip tile must be enabled before click');
  await fire(tile, 'click');
  await fire(video, 'loadedmetadata');
  assert.equal(ui['replay-toggle'].disabled, false, 'play must be enabled before click');
  await fire(ui['replay-toggle'], 'click');
  await fire(video, 'play');
  assert.equal(ui.scrubber.disabled, false, 'scrubber must be enabled before seek');
  const seek = 4.25;
  assert.ok(Number(ui.scrubber.min ?? 0) <= seek && seek <= Number(ui.scrubber.max), 'seek must be within the scrubber range');
  ui.scrubber.value = String(seek);
  await fire(ui.scrubber, 'input');
  await fire(video, 'seeking');

  function assertReview() {
    assert.equal(ui['clip-name'].textContent, 'Selected climb');
    assert.equal(video.src, 'http://studio.invalid/selected-overlay.mp4');
    assert.equal(video.paused, false);
    assert.equal(video.currentTime, seek);
    assert.equal(ui.jobs.children[0]?.textContent, 'Analyzing · Unfinished climb');
    assert.deepEqual(strip().map(tile => tile.attrs['aria-label'].split(',')[0]), ['Fixture climb', 'Selected climb']);
    assert.deepEqual(strip().map(tile => tile.attrs['aria-pressed']), ['false', 'true']);
  }
  const preview = ui['live-image'];
  assert.equal(preview.src, undefined, 'no frame has arrived before the seek');
  assertReview();
  deliver(); // The first response was pending while the operator used the player.
  await new Promise(setImmediate);
  assert.deepEqual([preview.src, preview.dataset.seq, preview.hidden], ['blob:fixture-1', '1', false]);
  assertReview();
  const before = calls.length;
  await tick(120); // Run the preview callback, not another status poll or reconnect.
  assert.deepEqual(calls.slice(before), ['/api/live.jpg']);
  assert.ok(ui['live-stage'].children.includes(preview), 'updated preview must still be mounted');
  assert.ok(preview.parentElement === ui['live-stage'], 'updated preview must belong to the live stage');
  assert.deepEqual([preview.src, preview.dataset.seq, preview.hidden], ['blob:fixture-2', '2', false]);
  assertReview();
  assert.deepEqual(calls.filter(url => url === '/api/status' || url.startsWith('POST /api/live/')), ['/api/status']);
}
const stripNames = ui => ui.filmstrip.children.filter(node => node !== ui['strip-empty']).map(tile => tile.attrs['aria-label'].split(',')[0]);
const review = n => ({id: `review-${n}`, name: `IMG_000${n}.MOV`, kind: 'source-review', overlay: `/review-${n}.mp4`, duration: 24});
const importJob = (n, status) => ({id: `job-${n}`, name: `IMG_000${n}.MOV`, status, detail: `${status} detail`, progress: .5, clips: 0});
const finished = n => ({...importJob(n, 'done'), progress: 1, detail: '0 confirmed clip(s). Full operator review available.'});
const announced = n => `IMG_000${n}.MOV: 0 confirmed clip(s). Full operator review available.`;

async function importCompletion() {
  const {ui, state, tick} = fixture(process.argv[2]);
  const [first, second] = state.clips;
  await new Promise(setImmediate);
  assert.equal(ui.filmstrip.children[0], ui['strip-empty'], 'the empty note stays the first child');
  assert.deepEqual(stripNames(ui), ['Fixture climb', 'Selected climb']);
  const shown = new Set(ui.filmstrip.children), before = Element.detached.length;
  state.imports = [importJob(1, 'analyzing')];
  await tick();
  assert.match(ui.jobs.children[0].textContent, /^Analyzing · IMG_0001\.MOV$/);
  Object.assign(state, {clips: [review(1), first, second], imports: [finished(1)]});
  await tick();
  assert.deepEqual(stripNames(ui), ['IMG_0001.MOV', 'Fixture climb', 'Selected climb'], 'the newest review leads the strip');
  assert.equal(ui.filmstrip.children[0], ui['strip-empty']);
  assert.deepEqual(Element.detached.slice(before).filter(node => shown.has(node)), [],
    'prepending a tile must not detach, and so unfocus, the tiles already shown');
  assert.equal(ui['clip-count'].textContent, '02', 'a source review is not a confirmed clip');
  assert.equal(ui['system-message'].textContent, announced(1));
  ui['system-message'].textContent = 'Later message';
  await tick();
  assert.equal(ui['system-message'].textContent, 'Later message', 'a finished import is announced once');

  state.imports = [importJob(3, 'analyzing'), importJob(2, 'queued'), finished(1)];
  await tick();
  state.imports = [finished(3), finished(2), finished(1)];
  await tick();
  assert.equal(ui['system-message'].textContent, announced(3) + ' ' + announced(2),
    'imports finishing between the same two polls are all announced');

  const kept = new Set(ui.filmstrip.children), mark = Element.detached.length;
  state.clips = [review(1), first];
  await tick();
  assert.deepEqual(stripNames(ui), ['IMG_0001.MOV', 'Fixture climb']);
  assert.deepEqual(Element.detached.slice(mark).filter(node => kept.has(node)).map(tile => tile.attrs['aria-label'].split(',')[0]),
    ['Selected climb'], 'a clip leaving the catalog removes only its own tile');
}

async function finishedBeforeBoot() {
  const {ui, state} = fixture(process.argv[2]);
  Object.assign(state, {clips: [review(1), ...state.clips], imports: [finished(1)]});
  await new Promise(setImmediate);
  assert.deepEqual(stripNames(ui), ['IMG_0001.MOV', 'Fixture climb', 'Selected climb']);
  assert.equal(ui['system-message'].textContent, 'Local engine connected. Footage stays on this Mac for seven days.',
    'a job finished before this page opened is not announced');
}

async function finishedWhileOffline() {
  const {ui, state, tick} = fixture(process.argv[2]);
  await new Promise(setImmediate);
  state.imports = [importJob(1, 'analyzing')];
  await tick();
  state.online = false;
  await tick();
  Object.assign(state, {online: true, clips: [review(1), ...state.clips], imports: [finished(1)]});
  await tick();
  assert.equal(ui['system-message'].textContent, announced(1), 'the reconnect notice must not hide a finished import');
}

async function ownUploadFinishesBeforeAnyPoll() {
  const {ui, state, calls} = fixture(process.argv[2], true, [device], {syntheticPicker: true});
  await new Promise(setImmediate);
  Object.assign(state, {uploadId: 'job-4', clips: [review(4), ...state.clips], imports: [finished(4)]});
  ui['video-input'].files = [{name: 'IMG_0004.MOV', type: 'video/quicktime'}];
  await fire(ui['video-input'], 'change');
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  assert.ok(calls.includes('POST /api/import'));
  assert.equal(ui['system-message'].textContent, announced(4), 'this page watches the job its own upload created');
}

async function uploadAnsweredAfterItsJobFinished() {
  const {ui, state, tick} = fixture(process.argv[2], true, [device], {syntheticPicker: true});
  await new Promise(setImmediate);
  let answer;
  Object.assign(state, {uploadId: 'job-5', holdUpload: new Promise(resolve => { answer = resolve; })});
  ui['video-input'].files = [{name: 'IMG_0005.MOV', type: 'video/quicktime'}];
  await fire(ui['video-input'], 'change');
  state.imports = [importJob(5, 'analyzing')];
  await tick();
  Object.assign(state, {clips: [review(5), ...state.clips], imports: [finished(5)]});
  await tick();
  assert.equal(ui['system-message'].textContent, announced(5));
  state.imports = [{...finished(5), detail: 'announced twice'}];
  answer(); // The upload response names a job whose result was already announced.
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  await tick();
  assert.equal(ui['system-message'].textContent, announced(5), 'a late upload response neither repeats nor replaces the result');
}

async function watchedImportVanishes() {
  const {ui, state, tick} = fixture(process.argv[2]);
  await new Promise(setImmediate);
  state.imports = [importJob(6, 'analyzing')];
  await tick();
  state.imports = []; // An engine restart or its job-list pruning dropped the job.
  await tick();
  assert.equal(ui['error-message'].textContent ?? '', '', 'one missing poll may only be a list that predates the job');
  await tick();
  const lost = 'IMG_0006.MOV: The engine no longer lists this import. Check the strip for its review.';
  assert.equal(ui['error-message'].textContent, lost);
  assert.equal(ui['error-notice'].hidden, false);
  ui['error-message'].textContent = '';
  for (let i = 0; i < 3; i++) await tick();
  assert.equal(ui['error-message'].textContent, '', 'a lost import is reported once');
  state.imports = [importJob(7, 'analyzing')];
  await tick();
  state.imports = [];
  await tick();
  state.imports = [finished(7)]; // Listed again before the second miss: an ordinary result.
  await tick();
  assert.equal(ui['system-message'].textContent, announced(7));
  assert.equal(ui['error-message'].textContent, '');
}

async function liveRejection() {
  const {ui, state, tick} = fixture(process.argv[2]);
  state.lastDecision = 'Member ownership is unconfirmed. No clip saved.';
  await new Promise(setImmediate);
  for (const status of ['running', 'stopped']) {
    state.status = status;
    state.detail = status === 'running' ? 'Local camera analysis.' : 'Camera is off.';
    await tick();
    assert.equal(ui['live-detail'].textContent, state.lastDecision);
  }
}

// Pending promises alone do not keep Node alive when the synthetic timers are idle.
function incomplete() { console.error('fixture scenarios did not finish'); process.exitCode = 1; }
process.once('beforeExit', incomplete);
Promise.all([blockedFileEvents(), liveRejection(), check(), previewWhileReviewing(), coldRecovery(false), coldRecovery(true), staleLookup(null), staleLookup([{id: 3, label: 'Old camera'}]),
  importCompletion(), finishedBeforeBoot(), finishedWhileOffline(), ownUploadFinishesBeforeAnyPoll(), uploadAnsweredAfterItsJobFinished(), watchedImportVanishes()])
  .catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => process.off('beforeExit', incomplete));
