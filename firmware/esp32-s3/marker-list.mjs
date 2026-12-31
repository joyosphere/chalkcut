import { readFileSync, writeFileSync } from 'node:fs';

export function generateMarkers(source, destination) {
  if (!source || !destination) throw new Error('supply both paths');
  let lines;
  try { lines = readFileSync(source, 'utf8').split(/\r?\n/); }
  catch { throw new Error('cannot read list'); }
  if (lines.at(-1) === '') lines.pop();
  if (!lines.length) throw new Error('line 1: empty list');
  const seen = new Set();
  for (const [index, bits] of lines.entries()) {
    if (!/^[01]{36}$/.test(bits)) throw new Error(`line ${index + 1}: expected 36 digits of 0 or 1`);
    if (seen.has(bits)) throw new Error(`line ${index + 1}: duplicate pattern`);
    seen.add(bits);
  }
  const rows = lines.map(bits => `    {"trial-6x6", "${bits}"},`);
  try {
    writeFileSync(destination, `#pragma once
#include "station_job.h"
static const StationMarker station_markers[] = {
${rows.join('\n')}
};
static const size_t station_marker_count = sizeof station_markers / sizeof station_markers[0];
`, { flag: 'wx' });
  } catch {
    throw new Error('cannot write header');
  }
  return lines;
}

if (import.meta.main) {
  try { generateMarkers(...process.argv.slice(2)); }
  catch (error) {
    console.error('Usage: node marker-list.mjs <list> <header> - ' + error.message);
    process.exitCode = 1;
  }
}
