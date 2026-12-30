/* Measured trace coverage. Pure helpers are shared by the player and Node tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReviewTimeline = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const finite = (n) => n !== null && n !== undefined && n !== '' && Number.isFinite(Number(n));
  function normalize(rows) {
    const byTime = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      if (finite(row?.t) && Number(row.t) >= 0) byTime.set(Number(row.t), row);
    }
    return [...byTime.values()].sort((a, b) => Number(a.t) - Number(b.t));
  }
  function cadence(rows, hz) {
    if (finite(hz) && Number(hz) > 0) return 1 / Number(hz);
    const deltas = rows.slice(1).map((row, i) => Number(row.t) - Number(rows[i].t)).filter((n) => n > 0 && n <= 0.25).sort((a, b) => a - b);
    return deltas.length ? deltas[Math.floor(deltas.length / 2)] : 0;
  }
  function stateKey(state) {
    const key = String(state || '').toUpperCase().replaceAll(' ', '_');
    return ['CLIMBING', 'ON_THE_MAT', 'TRANSITION', 'UNKNOWN'].includes(key) ? key : 'OTHER';
  }
  function build(input, hz) {
    const rows = normalize(input), interval = cadence(rows, hz), segments = [];
    for (let i = 0; i < rows.length - 1; i++) {
      const start = Number(rows[i].t), end = Number(rows[i + 1].t), state = stateKey(rows[i].state);
      // A dropped-frame interval is unmeasured, not an extension of the last state.
      if (!interval || end - start > interval * 1.5 + 1e-6 || !rows[i].state) continue;
      const prior = segments[segments.length - 1];
      if (prior && prior.state === state && Math.abs(prior.end - start) < 1e-6) prior.end = end;
      else segments.push({start, end, state});
    }
    return {rows, interval, segments};
  }
  function frameAt(model, t) {
    const {rows, interval} = model;
    if (!rows.length || !finite(t) || Number(t) < Number(rows[0].t)) return null;
    let low = 0, high = rows.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (Number(rows[middle].t) <= Number(t)) low = middle; else high = middle - 1;
    }
    const row = rows[low], elapsed = Number(t) - Number(row.t);
    if (elapsed < 1e-6) return row;
    const next = rows[low + 1];
    return next && interval && Number(next.t) - Number(row.t) <= interval * 1.5 + 1e-6 ? row : null;
  }
  function stepTime(model, t, direction, duration) {
    const timestamps = model.rows.map((row) => Number(row.t));
    const target = direction > 0 ? timestamps.find((n) => n > t + 1e-5) : timestamps.findLast((n) => n < t - 1e-5);
    return Math.max(0, Math.min(Number.isFinite(duration) ? duration : Infinity, target ?? t));
  }
  return {build, frameAt, stepTime, stateKey};
});
