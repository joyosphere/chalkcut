'use strict';
(() => {
  const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map((el) => [el.id, el]));
  const video = ui['replay-video'];
  const tiles = new Map();
  let clips = [], selected = null, mode = 'overlay', trace = [], traceRequest = 0;
  let reviewTimeline = ReviewTimeline.build([]);
  let sourceVersion = 0, online = false, liveBusy = false, liveRunning = false;
  let pollTimer, previewTimer, previewController, previewURL, previewTag;
  let previewSession = null, previewEpoch = 0, stopping = false, lastLive = {};
  let manualCamera = null;
  // Remember only explicit format choices on this Mac, never sticker IDs or footage.
  const profilesKey = 'chalkcut.field.camera-formats.v1';
  let cameraProfiles = new Map();
  try { cameraProfiles = new Map(JSON.parse(localStorage.getItem(profilesKey) || '[]')); } catch {}
  let uploads = [], uploadBusy = false, remoteJobs = [], frameLoop;
  let lastTraceRow = null;
  const reportedJobs = new Set(), watchedJobs = new Map();

  const message = (text) => { ui['system-message'].textContent = text; };
  function error(text) {
    ui['error-message'].textContent = text;
    ui['error-notice'].hidden = false;
  }
  function safeURL(value) {
    if (typeof value !== 'string' || !value) return null;
    try { const url = new URL(value, location.href); return url.origin === location.origin && ['http:', 'https:'].includes(url.protocol) ? url.href : null; } catch { return null; }
  }
  async function request(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, {cache: 'no-store', ...options, signal: controller.signal});
      const data = await response.json();
      if (!response.ok || data.error) throw new Error(data.error || `Request failed (${response.status}).`);
      return data;
    } finally { clearTimeout(timer); }
  }
  function value(data) {
    if (data === null || data === undefined || data === '') return '—';
    if (typeof data === 'object') return value(data.label ?? data.status ?? data.state ?? data.id ?? data.value);
    return String(data).replaceAll('_', ' ');
  }
  function seconds(data) { const number = Number(data); return Number.isFinite(number) ? number : 0; }
  function time(data) { const number = Math.max(0, seconds(data)); return `${Math.floor(number / 60)}:${String(Math.floor(number % 60)).padStart(2, '0')}`; }
  function stateValue(data) { return value(data).toUpperCase(); }
  function detection(data, yes, no) { return typeof data === 'boolean' ? (data ? yes : no) : value(data); }
  function setConnection(connected) {
    online = connected;
    ui.connection.classList.toggle('online', connected);
    ui.connection.classList.toggle('offline', !connected);
    ui['connection-text'].textContent = connected ? 'Engine connected' : 'Engine offline';
  }
  function updateCameraControls() {
    ui['camera-start'].hidden = liveRunning;
    ui['camera-stop'].hidden = !liveRunning;
    ui['camera-start'].disabled = liveBusy || !online || !ui['camera-select'].value;
    ui['camera-stop'].disabled = liveBusy || !online;
    for (const id of ['camera-select', 'camera-refresh', 'rotation', 'require-4k', 'marker-ids']) ui[id].disabled = liveBusy || liveRunning;
  }
  function cameraLabel() { return ui['camera-select'].selectedOptions[0]?.textContent || ''; }
  const isPhone = (label) => /iphone|continuity|아이폰|연속성/i.test(label);
  function profileHint() {
    ui['camera-profile'].textContent = !ui['camera-select'].value ? '' : ui['require-4k'].checked ? 'Native 4K · 30 fps' : '1080p · 30 fps';
    ui['retry-hd'].hidden = !(lastLive.status === 'error' && String(lastLive.device) === ui['camera-select'].value && ui['require-4k'].checked && /does not support requested native/i.test(lastLive.detail || ''));
  }
  function applyProfile() {
    const label = cameraLabel();
    const saved = cameraProfiles.get(label);
    ui['require-4k'].checked = typeof saved?.require4k === 'boolean' ? saved.require4k : !/FaceTime|built.in|내장/i.test(label);
    ui.rotation.value = [0, 90, 180, 270].includes(saved?.rotation) ? String(saved.rotation) : '0';
    profileHint();
  }
  function rememberFormat() {
    const label = cameraLabel();
    if (!label || !ui['camera-select'].value) return;
    cameraProfiles.set(label, {require4k: ui['require-4k'].checked, rotation: Number(ui.rotation.value)});
    try { localStorage.setItem(profilesKey, JSON.stringify([...cameraProfiles])); } catch {}
    profileHint();
  }
  let cameraList = 'pending', checkListOnRecovery = false, cameraListRequest = 0;
  async function cameras() {
    const requestId = ++cameraListRequest;
    cameraList = 'pending';
    ui['camera-refresh'].disabled = true;
    const select = ui['camera-select'], previous = cameraLabel();
    try {
      const data = await request('/api/cameras');
      if (requestId !== cameraListRequest) return;
      const options = (data.cameras || []).map((camera) => new Option(camera.label || `Camera ${camera.id}`, String(camera.id)));
      select.replaceChildren(...(options.length ? options : [new Option('No camera found', '')]));
      const choice = (liveRunning && options.find((o) => o.value === String(lastLive.device))) ||
        options.find((o) => o.text === manualCamera) || options.find((o) => isPhone(o.text) && !/desk\s*view|데스크\s*뷰/i.test(o.text)) || options.find((o) => o.text === previous) || options[0];
      if (choice) select.value = choice.value;
      applyProfile();
      cameraList = 'ready';
    } catch {
      if (requestId !== cameraListRequest) return;
      cameraList = 'failed';
      select.replaceChildren(new Option('Camera lookup unavailable', ''));
      message('Camera lookup failed. Check the engine, then refresh sources.');
    } finally { if (requestId === cameraListRequest) updateCameraControls(); }
  }
  ui['camera-select'].addEventListener('change', () => { manualCamera = cameraLabel(); applyProfile(); });
  ui['require-4k'].addEventListener('change', rememberFormat);
  ui.rotation.addEventListener('change', rememberFormat);
  ui['retry-hd'].addEventListener('click', () => {
    if (!online || liveBusy || liveRunning) return;
    ui['require-4k'].checked = false; rememberFormat();
    ui['camera-form'].requestSubmit();
  });
  function markerIds() {
    const raw = ui['marker-ids'].value.trim();
    if (!raw) return [];
    const parts = raw.split(/[\s,]+/).filter(Boolean);
    if (parts.some((id) => !/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) > 49)) throw new Error('Use comma-separated sticker IDs from 0 to 49.');
    return [...new Set(parts.map(Number))];
  }
  ui['camera-form'].addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!online || liveBusy || liveRunning) return;
    try {
      const ids = markerIds(); liveBusy = true; stopping = false; updateCameraControls();
      message('Starting live analysis. No clips will be saved.');
      await request('/api/live/start', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({device: ui['camera-select'].value, rotation: Number(ui.rotation.value), require4k: ui['require-4k'].checked, ids})});
      await poll();
    } catch (cause) { error(cause.message || 'The camera could not start.'); }
    finally { liveBusy = false; updateCameraControls(); }
  });
  ui['camera-stop'].addEventListener('click', async () => {
    if (!online || liveBusy) return;
    liveBusy = true; stopping = true; setPreviewSession(null); updateCameraControls();
    try { await request('/api/live/stop', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'}); message('Stopping camera. Clip review stays available.'); await poll(); }
    catch (cause) { stopping = false; error(cause.message || 'The camera could not stop.'); }
    finally { liveBusy = false; updateCameraControls(); }
  });
  ui['camera-refresh'].addEventListener('click', cameras);
  function blankPreview() {
    const img = ui['live-image'];
    img.hidden = true; img.removeAttribute('src'); delete img.dataset.seq;
    ui['live-empty'].hidden = false; ui['live-hud'].hidden = true;
    ui['live-clock'].textContent = '—';
    if (previewURL) URL.revokeObjectURL(previewURL);
    previewURL = previewTag = null;
  }
  function setPreviewSession(session) {
    if (previewSession === session) return;
    previewSession = session; const epoch = ++previewEpoch;
    clearTimeout(previewTimer); previewController?.abort(); blankPreview();
    if (session !== null) pullFrame(epoch, session);
  }
  async function pullFrame(epoch, session) {
    const controller = new AbortController(); previewController = controller;
    const timeout = setTimeout(() => controller.abort(), 3500);
    let nextURL;
    try {
      const res = await fetch('/api/live.jpg', {cache: 'no-store', signal: controller.signal,
        headers: previewTag ? {'If-None-Match': previewTag} : {}});
      if (epoch !== previewEpoch || res.status === 304) return;
      if (res.status !== 200 || res.headers.get('X-Camera-Session') !== String(session)) { blankPreview(); return; }
      const bytes = await res.blob();
      if (epoch !== previewEpoch) return;
      nextURL = URL.createObjectURL(bytes);
      const probe = new Image(); probe.src = nextURL; await probe.decode();
      if (epoch !== previewEpoch) return;
      const img = ui['live-image'], oldURL = previewURL;
      img.src = previewURL = nextURL; nextURL = null;
      img.dataset.seq = res.headers.get('X-Frame-Sequence'); previewTag = res.headers.get('ETag');
      img.hidden = false; ui['live-empty'].hidden = true; ui['live-hud'].hidden = false;
      ui['live-clock'].textContent = `${seconds(res.headers.get('X-Frame-Time')).toFixed(1)} s`;
      if (oldURL) URL.revokeObjectURL(oldURL);
    } catch {
      if (epoch === previewEpoch) { blankPreview(); ui['live-empty-copy'].textContent = 'Waiting for a fresh camera frame.'; }
    } finally {
      clearTimeout(timeout); if (nextURL) URL.revokeObjectURL(nextURL);
      if (epoch === previewEpoch) previewTimer = setTimeout(() => pullFrame(epoch, session), 120);
    }
  }
  function renderLive(live = {}) {
    lastLive = live;
    const status = String(live.status || 'stopped').toLowerCase(), failed = status === 'error';
    liveRunning = ['running','starting','stopping'].includes(status);
    if (!liveRunning) stopping = false;
    const ready = status === 'running' && !stopping && live.seq > 0;
    if (!online) {
      ui['live-status'].textContent = 'UNKNOWN';
      ui['live-empty-title'].textContent = 'Camera status unknown.';
      ui['live-empty-copy'].textContent = 'Waiting for the engine to reconnect.';
    } else {
      ui['live-status'].textContent = ready ? 'LIVE' : status === 'starting' ? 'STARTING' : stopping || status === 'stopping' ? 'STOPPING' : failed ? 'CAMERA ERROR' : 'CAMERA OFF';
      ui['live-empty-title'].textContent = failed ? 'Camera unavailable.' : status === 'starting' ? 'Opening camera…' : stopping || status === 'stopping' ? 'Stopping camera…' : ready ? 'Receiving preview…' : 'Camera is off.';
      ui['live-empty-copy'].textContent = failed || status === 'starting' ? live.detail : ready ? 'Waiting for the first preview frame.' : liveRunning ? 'Releasing the camera.' : 'Choose a camera, then start.';
    }
    ui['live-status'].classList.toggle('is-live', ready); ui['live-status'].classList.toggle('is-error', failed);
    ui['live-permission-note'].hidden = !online || liveRunning || failed;
    const row = live.row || {}, meta = live.meta || {}, input = meta.input || {};
    ui['live-state'].textContent = row.state ? stateValue(row.state) : liveRunning ? 'Awaiting frame' : 'Awaiting input';
    ui['live-feet'].textContent = `LEFT ${stateValue(row.left)}   RIGHT ${stateValue(row.right)}`;
    ui['live-detail'].textContent = !online || failed ? 'Review playback is still available.' : live.lastDecision || live.detail || 'Camera is off.';
    const w=input.actual_width ?? meta.width, h=input.actual_height ?? meta.height, fps=input.actual_fps ?? meta.fps;
    ui['live-dimensions'].textContent = liveRunning && w && h ? `${w} × ${h}${fps ? ` / ${Number(fps).toFixed(0)} FPS` : ''}${meta.analysisHz > 0 ? ` · ${meta.analysisHz} Hz analysis` : ''}` : 'Awaiting input format';
    setPreviewSession(ready ? live.session : null);
    profileHint(); updateCameraControls();
  }
  function sourceReview(clip) { return clip.kind === 'source-review'; }
  function clipDescription(clip) { return sourceReview(clip) ? 'SOURCE REVIEW · Full recording' : `CLIMB · ${time(clip.duration ?? seconds(clip.end) - seconds(clip.start))}`; }
  function buildTile(clip) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'clip-tile'; button.setAttribute('aria-pressed', 'false');
    const image = document.createElement('span'); image.className = 'clip-image no-poster';
    const placeholder = document.createElement('span'); placeholder.className = 'poster-fallback'; const brand = document.createElement('img'); brand.src = '/static/brand/chalkcut-wordmark.svg'; brand.alt = ''; placeholder.append(brand); image.append(placeholder);
    const duration = document.createElement('span'); duration.className = 'duration'; image.append(duration);
    const name = document.createElement('span'); name.className = 'clip-label';
    const detail = document.createElement('span'); detail.className = 'clip-sub';
    button.append(image, name, detail); button.addEventListener('click', () => selectClip(clip.id));
    const tile = {button, image, duration, name, detail, poster: null}; tiles.set(String(clip.id), tile); return tile;
  }
  function renderClips(next) {
    clips = Array.isArray(next) ? next : [];
    const ids = new Set(clips.map((clip) => String(clip.id)));
    for (const [id, tile] of tiles) if (!ids.has(id)) { tile.button.remove(); tiles.delete(id); }
    ui['strip-empty'].hidden = clips.length > 0;
    ui['clip-count'].textContent = String(clips.filter((clip) => !sourceReview(clip)).length).padStart(2, '0');
    const order = [];
    for (const clip of clips) {
      const tile = tiles.get(String(clip.id)) || buildTile(clip);
      order.push(tile.button);
      tile.button.dataset.kind = clip.kind || 'clip';
      tile.name.textContent = clip.name || 'Untitled clip'; tile.detail.textContent = sourceReview(clip) ? 'SOURCE REVIEW' : clip.ownership === 'registered-tag' ? 'STICKER MATCHED' : 'OPERATOR REVIEW';
      tile.duration.textContent = time(clip.duration ?? seconds(clip.end) - seconds(clip.start));
      tile.button.setAttribute('aria-label', `${tile.name.textContent}, ${clipDescription(clip)}`);
      tile.button.setAttribute('aria-pressed', String(String(selected?.id) === String(clip.id)));
      const poster = safeURL(clip.poster);
      if (poster && tile.poster !== poster) {
        tile.poster = poster; const img = document.createElement('img'); img.alt = ''; img.loading = 'lazy'; img.src = poster;
        img.addEventListener('load', () => tile.image.classList.remove('no-poster'));
        img.addEventListener('error', () => { img.remove(); tile.image.classList.add('no-poster'); });
        tile.image.querySelector(':scope > img')?.remove(); tile.image.prepend(img);
      }
    }
    // Follow the catalog's newest-first order. Moving a node detaches it and drops its focus,
    // so walk from the end and move only tiles that are new or out of place.
    let after = null;
    for (const button of order.reverse()) {
      if (button.parentElement !== ui.filmstrip || button.nextElementSibling !== after) ui.filmstrip.insertBefore(button, after);
      after = button;
    }
    if (!selected && clips.length) selectClip(clips[0].id);
    if (selected && !ids.has(String(selected.id))) resetReview();
  }
  function resetReview() {
    selected = null; trace = []; traceRequest++; sourceVersion++; video.pause(); video.removeAttribute('src'); video.load(); video.hidden = true; ui['review-empty'].hidden = false;
    reviewTimeline = ReviewTimeline.build([]); renderReviewTimeline();
    ui['clip-name'].textContent = 'No clip selected'; ui['clip-meta'].textContent = 'Choose a clip from the strip below.'; ui['open-video'].hidden = true;
    for (const id of ['replay-toggle', 'scrubber', 'playback-speed', 'fullscreen', 'view-overlay', 'view-clean']) ui[id].disabled = true;
    ui['review-status'].textContent = 'INDEPENDENT PLAYBACK'; ui['ownership-note'].textContent = 'Local analysis. No footage is shared.'; ui['trace-status'].textContent = 'Frame evidence will appear when a clip is selected.';
    renderCutSummary(null); renderFrame(null); syncTransport();
  }
  async function selectClip(id) {
    const clip = clips.find((entry) => String(entry.id) === String(id)); if (!clip) return;
    const token = ++traceRequest; selected = clip; trace = []; lastTraceRow = null;
    reviewTimeline = ReviewTimeline.build([]); renderReviewTimeline();
    for (const [tileId, tile] of tiles) tile.button.setAttribute('aria-pressed', String(tileId === String(id)));
    ui['clip-name'].textContent = clip.name || 'Untitled clip';
    ui['clip-meta'].textContent = `${sourceReview(clip) ? 'Source review, not a qualified climb' : 'Saved climb'} · ${time(clip.duration)} · ${value(clip.source)}`;
    ui['review-status'].textContent = sourceReview(clip) ? 'SOURCE REVIEW' : 'INDEPENDENT PLAYBACK';
    ui['ownership-note'].textContent = clip.ownership === 'registered-tag' ? `Local sticker match${clip.markerId !== undefined ? ` · ID ${clip.markerId}` : ''}. Saved privately on this Mac.` : 'Operator review only. Sticker ownership is not verified. No delivery.';
    ui['view-overlay'].disabled = !safeURL(clip.overlay); ui['view-clean'].disabled = !safeURL(clip.clean);
    mode = safeURL(clip.overlay) ? 'overlay' : 'clean'; loadVideo(false);
    renderCutSummary(null); renderFrame(null); ui['trace-status'].textContent = 'Loading frame evidence…';
    const url = safeURL(clip.trace);
    if (!url) { ui['trace-status'].textContent = 'No frame evidence is available for this recording.'; return; }
    try {
      const data = await request(url);
      if (token !== traceRequest) return;
      reviewTimeline = ReviewTimeline.build(data.rows, data.analysisHz ?? data.meta?.analysisHz);
      trace = reviewTimeline.rows; renderReviewTimeline();
      ui['trace-status'].textContent = trace.length ? `${trace.length.toLocaleString()} measured frames · Synced to playback` : 'No measured frames in this recording.';
      renderCutSummary(data); syncFrame();
    } catch (cause) { if (token === traceRequest) { ui['trace-status'].textContent = 'Frame evidence could not load. Video playback is still available.'; error(cause.message); } }
  }
  function renderCutSummary(data) {
    const section = ui['cut-summary']; section.replaceChildren();
    const cuts = Array.isArray(data?.cuts) ? data.cuts : [];
    section.hidden = !cuts.length;
    if (!cuts.length) return;
    const heading = document.createElement('h4'); heading.textContent = 'Post-analysis · Source timeline'; section.append(heading);
    cuts.forEach((cut, index) => {
      const article = document.createElement('article'), list = document.createElement('dl');
      const add = (label, number) => {
        if (number === null || number === undefined || !Number.isFinite(Number(number))) return;
        const term = document.createElement('dt'), detail = document.createElement('dd');
        term.textContent = label; detail.textContent = `${Number(number).toFixed(2)} s`; list.append(term, detail);
      };
      add(cuts.length > 1 ? `Climb ${index + 1} · Takeoff` : 'Takeoff evidence', cut.takeoff);
      add('Physical contact', cut.end); add('Landing confirmed', cut.confirmedAt);
      article.append(list); section.append(article);
    });
    const note = document.createElement('p'); note.textContent = 'These are final cut timings, not the state at the playhead. Landing confirmation may occur after the saved clip ends.'; section.append(note);
  }
  function loadVideo(preserve) {
    if (!selected) return;
    const url = safeURL(selected[mode]);
    const position = preserve ? video.currentTime : 0, playing = preserve && !video.paused;
    const version = ++sourceVersion; video.pause(); ui['video-error'].hidden = true;
    ui['review-overlay-hud'].hidden = true;
    ui['view-overlay'].setAttribute('aria-pressed', String(mode === 'overlay')); ui['view-clean'].setAttribute('aria-pressed', String(mode === 'clean'));
    if (!url) { video.hidden = true; ui['review-empty'].hidden = false; return; }
    ui['review-empty'].hidden = true; video.hidden = false; video.controls = false;
    ui['open-video'].href = url; ui['open-video'].hidden = false;
    video.src = url; video.load();
    video.addEventListener('loadedmetadata', () => {
      if (version !== sourceVersion) return;
      video.playbackRate = Number(ui['playback-speed'].value);
      video.currentTime = Math.min(position, Number.isFinite(video.duration) ? video.duration : position);
      for (const id of ['replay-toggle', 'scrubber', 'playback-speed', 'fullscreen']) ui[id].disabled = false;
      renderReviewTimeline(); syncTransport(); syncFrame(); if (playing) video.play().catch(() => {});
    }, {once: true});
  }
  ui['view-overlay'].addEventListener('click', () => { if (mode !== 'overlay') { mode = 'overlay'; loadVideo(true); } });
  ui['view-clean'].addEventListener('click', () => { if (mode !== 'clean') { mode = 'clean'; loadVideo(true); } });
  function frameAt(t) {
    return ReviewTimeline.frameAt(reviewTimeline, t);
  }
  function renderReviewTimeline() {
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : seconds(selected?.duration);
    const segments = document.createDocumentFragment();
    if (duration > 0) for (const segment of reviewTimeline.segments) {
      const start = Math.max(0, segment.start), end = Math.min(duration, segment.end);
      if (end <= start) continue;
      const span = document.createElement('span'); span.className = 'state-segment'; span.dataset.stateKey = segment.state;
      span.style.left = `${start / duration * 100}%`; span.style.width = `${(end - start) / duration * 100}%`;
      segments.append(span);
    }
    ui['state-segments'].replaceChildren(segments);
  }
  function renderReviewHUD(row) {
    const hud = ui['review-overlay-hud'];
    hud.hidden = mode !== 'overlay' || !selected || !row || video.hidden;
    if (hud.hidden) return;
    hud.dataset.stateKey = ReviewTimeline.stateKey(row.state);
    ui['review-hud-state'].textContent = row.state ? stateValue(row.state) : 'NO STATE EVIDENCE';
    ui['review-hud-time'].textContent = `${Number(row.t).toFixed(2)} s`;
    const feet = [];
    if (row.left !== null && row.left !== undefined && row.left !== '') feet.push(`L ${stateValue(row.left)}`);
    if (row.right !== null && row.right !== undefined && row.right !== '') feet.push(`R ${stateValue(row.right)}`);
    ui['review-hud-feet'].textContent = feet.join(' · ');
    const readings = [], evidence = row.evidence || {};
    const add = (label, number, unit) => {
      if (typeof number === 'number' && Number.isFinite(number)) readings.push(`${label} ${number.toFixed(2)}${unit}`);
    };
    if (evidence.landing_weighted_seconds > 0) add('Landing', evidence.landing_weighted_seconds, ' weighted s');
    else if (evidence.air_elapsed > 0) add('Air', evidence.air_elapsed, ' s');
    if (typeof row.person === 'boolean') readings.push(row.person ? 'Person detected' : 'No person');
    if (typeof row.mat === 'boolean') readings.push(row.mat ? 'Boundary available' : 'No boundary');
    ui['review-hud-evidence'].textContent = readings.join(' · ');
  }
  function renderFrame(row) {
    ui['frame-time'].textContent = selected ? `${video.currentTime.toFixed(2)} s` : '—';
    renderReviewHUD(row);
    if (row === lastTraceRow && row) return;
    lastTraceRow = row;
    ui['review-state'].textContent = row?.state ? stateValue(row.state) : selected ? 'No frame evidence' : 'Awaiting clip';
    ui['review-state'].dataset.state = String(row?.state || '').toLowerCase();
    ui['decision-hint'].textContent = value(row?.hint ?? row?.detail ?? row?.reason ?? row?.evidence?.reason) !== '—' ? value(row.hint ?? row.detail ?? row.reason ?? row.evidence.reason) : row ? 'Measured evidence for the current playback frame.' : 'Playback and frame evidence are linked to the same timeline.';
    ui['left-foot'].textContent = stateValue(row?.left); ui['right-foot'].textContent = stateValue(row?.right);
    ui['frame-vote'].textContent = stateValue(row?.vote);
    ui['person-value'].textContent = detection(row?.person, 'Detected', 'Not detected');
    ui['mat-value'].textContent = detection(row?.mat, 'Available', 'Unavailable');
    ui['marker-value'].textContent = value(row?.marker);
    const evidence = document.createElement('dl');
    const addEvidence = (label, data, unit = '') => {
      if (data === undefined || data === null || data === '') return;
      const term = document.createElement('dt'), detail = document.createElement('dd');
      term.textContent = label;
      detail.textContent = typeof data === 'number' ? `${Number(data.toFixed(3))}${unit}` : value(data);
      evidence.append(term, detail);
    };
    addEvidence('Source time', row?.source_t, ' s');
    addEvidence('Event', row?.event);
    addEvidence('Track', row?.trackId);
    addEvidence('Air confirmation', row?.evidence?.air_elapsed, ' s');
    addEvidence('Landing evidence', row?.evidence?.landing_weighted_seconds, ' weighted s');
    addEvidence('Both feet down', row?.evidence?.bilateral_down_seconds, ' s');
    addEvidence('Marker samples', row?.evidence?.marker_samples);
    addEvidence('Marker evidence', row?.evidence?.marker_reason);
    addEvidence('Inference', row?.inference_ms, ' ms');
    if (row?.marker_conflict) addEvidence('Marker conflict', 'Detected');
    if (row?.track_conflict) addEvidence('Track conflict', 'Detected');
    if (row?.ambiguous) addEvidence('Ambiguity', 'Unresolved');
    ui['evidence-detail'].replaceChildren(evidence);
  }
  function syncFrame() { renderFrame(frameAt(video.currentTime)); }
  function syncTransport() {
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    ui.scrubber.max = String(duration || 1); ui.scrubber.value = String(Math.min(video.currentTime, duration)); ui.scrubber.style.setProperty('--progress', `${duration ? video.currentTime / duration * 100 : 0}%`);
    const row = frameAt(video.currentTime);
    ui.scrubber.setAttribute('aria-valuetext', `${video.currentTime.toFixed(2)} seconds of ${duration.toFixed(2)} seconds, ${row?.state ? stateValue(row.state) : 'no frame evidence'}`);
    ui['playback-time'].textContent = `${time(video.currentTime)} / ${time(duration)}`;
    ui['replay-toggle'].setAttribute('aria-label', video.paused ? video.ended ? 'Replay clip' : 'Play clip' : 'Pause clip');
    ui['replay-toggle'].querySelector('use').setAttribute('href', video.paused ? '#i-play' : '#i-pause');
  }
  function animatePlayback() { syncTransport(); syncFrame(); if (!video.paused) frameLoop = requestAnimationFrame(animatePlayback); }
  async function togglePlayback() { if (!video.src) return; if (video.paused) { if (video.ended) video.currentTime = 0; try { await video.play(); } catch (cause) { error('Playback could not start. Try opening the video directly.'); } } else video.pause(); }
  ui['replay-toggle'].addEventListener('click', togglePlayback); video.addEventListener('click', togglePlayback);
  video.addEventListener('play', () => { cancelAnimationFrame(frameLoop); animatePlayback(); });
  for (const name of ['pause', 'ended', 'timeupdate', 'seeking', 'durationchange']) video.addEventListener(name, () => { syncTransport(); syncFrame(); });
  video.addEventListener('durationchange', renderReviewTimeline);
  video.addEventListener('error', () => { if (!selected) return; ui['video-error'].textContent = 'This video could not be played. Try the other version or open the file directly.'; ui['video-error'].hidden = false; });
  ui.scrubber.addEventListener('input', () => { video.currentTime = Number(ui.scrubber.value); syncTransport(); syncFrame(); });
  ui.scrubber.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || ui.scrubber.disabled) return;
    event.preventDefault();
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    video.currentTime = event.key === 'Home' ? 0 : event.key === 'End' ? duration : ReviewTimeline.stepTime(reviewTimeline, video.currentTime, event.key === 'ArrowRight' ? 1 : -1, duration);
    syncTransport(); syncFrame();
  });
  ui['playback-speed'].addEventListener('change', () => { video.playbackRate = Number(ui['playback-speed'].value); });
  ui.fullscreen.addEventListener('click', async () => { try { if (document.fullscreenElement) await document.exitFullscreen(); else if (ui['replay-stage'].requestFullscreen) await ui['replay-stage'].requestFullscreen(); else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen(); } catch { error('Full screen is unavailable in this window.'); } });
  function renderJobs() {
    ui.jobs.replaceChildren();
    const current = uploads.find((upload) => upload.status === 'uploading') || uploads.find((upload) => upload.status === 'queued');
    const remote = remoteJobs.find((job) => ['queued', 'processing', 'analyzing', 'running'].includes(String(job.status).toLowerCase()));
    const job = current || remote;
    if (!job) return;
    const name = document.createElement('span'); name.className = 'job-name'; name.textContent = `${current ? current.status === 'queued' ? 'Queued' : 'Uploading' : 'Analyzing'} · ${job.name}`; name.title = job.detail || job.name;
    const progress = document.createElement('progress'); progress.max = 1; progress.setAttribute('aria-label', `${current ? 'Upload' : 'Analysis'} progress`);
    if (Number.isFinite(Number(job.progress))) progress.value = Math.min(1, Math.max(0, Number(job.progress)));
    ui.jobs.append(name, progress);
  }
  function upload(file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest(); xhr.open('POST', '/api/import'); xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name)); xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
      xhr.upload.addEventListener('progress', (event) => { if (event.lengthComputable) onProgress(event.loaded / event.total); });
      xhr.addEventListener('load', () => { let data; try { data = JSON.parse(xhr.responseText); } catch { reject(new Error('The engine returned an invalid upload response.')); return; } if (xhr.status >= 200 && xhr.status < 300 && !data.error) resolve(data); else reject(new Error(data.error || `Upload failed (${xhr.status}).`)); });
      xhr.addEventListener('error', () => reject(new Error('Upload interrupted. Check the local engine and try again.')));
      xhr.addEventListener('abort', () => reject(new Error('Upload canceled.'))); xhr.send(file);
    });
  }
  async function drainUploads() {
    if (uploadBusy) return; uploadBusy = true;
    while (uploads.some((entry) => entry.status === 'queued')) {
      const entry = uploads.find((item) => item.status === 'queued'); entry.status = 'uploading'; renderJobs(); message(`Uploading ${entry.name} to the local engine…`);
      try { const {id} = await upload(entry.file, (progress) => { entry.progress = progress; renderJobs(); }); const settled = remoteJobs.some((job) => job.id === id && ['done', 'error'].includes(job.status)); // A poll may report the result before this response arrives.
        if (id && !settled) watchedJobs.set(id, {name: entry.name, missed: 0}); entry.status = 'done'; if (!settled) message(`${entry.name} imported. Analysis continues locally.`); }
      catch (cause) { entry.status = 'error'; error(`${entry.name}: ${cause.message}`); }
      renderJobs(); poll();
    }
    uploads = uploads.filter((entry) => entry.status === 'queued' || entry.status === 'uploading'); uploadBusy = false;
  }
  function addFiles(files) {
    const accepted = [...files].filter((file) => file.type.startsWith('video/') || /\.(mov|mp4|m4v|mkv|avi|webm)$/i.test(file.name));
    if (!accepted.length) { error('Choose a video file such as MOV or MP4.'); return; }
    for (const file of accepted) uploads.push({file, name: file.name, status: 'queued', progress: 0});
    renderJobs(); drainUploads();
  }
  // Only synthetic transfer fixtures supply a picker; the Field shell has none.
  ui['video-input']?.addEventListener('change', () => { addFiles(ui['video-input'].files); ui['video-input'].value = ''; });
  for (const type of ['dragover', 'drop']) {
    document.addEventListener(type, (event) => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault();
    });
  }
  ui['dismiss-error'].addEventListener('click', () => { ui['error-notice'].hidden = true; });
  ui['strip-prev'].addEventListener('click', () => ui.filmstrip.scrollBy({left: -Math.max(300, ui.filmstrip.clientWidth * .6), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'}));
  ui['strip-next'].addEventListener('click', () => ui.filmstrip.scrollBy({left: Math.max(300, ui.filmstrip.clientWidth * .6), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'}));
  let polling = false;
  async function poll() {
    if (polling) return; polling = true;
    try {
      const data = await request('/api/status'); const recovered = !online; setConnection(true); renderLive(data.live); renderClips(data.clips); remoteJobs = data.imports || []; renderJobs();
      for (const job of remoteJobs) if (job.status === 'error' && !reportedJobs.has(job.id)) { reportedJobs.add(job.id); error(`${job.name}: ${job.detail || 'Analysis failed.'}`); }
      // Announce only imports this page started or saw running; a page opened later does not replay old results.
      const finished = [];
      for (const job of remoteJobs) {
        if (job.status === 'done') { if (watchedJobs.delete(job.id)) finished.push(`${job.name}: ${job.detail || 'Analysis finished.'}`); }
        else if (job.status === 'error') watchedJobs.delete(job.id);
        else watchedJobs.set(job.id, {name: job.name, missed: 0});
      }
      // The engine forgets jobs when it restarts or prunes its list. One miss may be a list that predates the job.
      const listed = new Set(remoteJobs.map((job) => job.id));
      const lost = [];
      for (const [id, watch] of watchedJobs) if (!listed.has(id) && ++watch.missed > 1) { watchedJobs.delete(id); lost.push(watch.name); }
      if (lost.length) error(`${lost.join(', ')}: The engine no longer lists this import. Check the strip for its review.`);
      if (recovered) checkListOnRecovery = true;
      if (checkListOnRecovery && cameraList !== 'pending') {
        checkListOnRecovery = false;
        if (cameraList === 'failed') cameras();
      }
      if (recovered) message('Local engine connected. Footage stays on this Mac for seven days.');
      if (finished.length) message(finished.join(' ')); // After the reconnect notice, so a result is never hidden.
    } catch (cause) { setConnection(false); renderLive(); message('Local engine unavailable. Reconnecting automatically; review playback is unaffected.'); }
    finally { polling = false; }
  }
  async function tick() { await poll(); pollTimer = setTimeout(tick, 750); }
  tick(); cameras();
  window.addEventListener('beforeunload', () => { clearTimeout(pollTimer); setPreviewSession(null); cancelAnimationFrame(frameLoop); });
})();
