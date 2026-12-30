import { writeFileSync } from 'node:fs';
import { renderTrialLabelZpl } from '../../apps/checkin/server/src/render-trial-label-zpl.ts';

const [, , size, destination, app = 'chalkcut_e2p', refill = 'OFF', next = 'OFF'] = process.argv;
const response = app === 'chalkcut_e2v';
const selected = [refill, next].filter(flag => flag !== 'OFF');
if (process.argv.length > 7 || (!response && app !== 'chalkcut_e2p') ||
    (selected.length && !(selected.length === 1 && selected[0] === 'ON' && response && size === '76'))) {
  throw new RangeError('Invalid trial selection');
}

// Generated once with crypto.randomUUIDv7(). Rebuilding must not authorise another attempt.
const jobs = new Map(response ? [
  ['72', '01a2b378-bb03-7ec1-9a89-9f9915c63bda'],
  ['76', '01a2b378-bb04-7072-91df-cfcf6d1aa32c'],
] : [
  ['72', '01a2b266-c575-79ad-a511-2f3f6e4f6a32'],
  ['76', '01a2b266-c575-7ca2-b33b-694c36f7b05b'],
]);
if (!jobs.has(size)) throw new RangeError('Select one trial: 72 or 76');
let job = jobs.get(size);
let attempt = (response ? 'verify' : 'attempt') + size;
if (refill === 'ON') {
  job = '01a2b5e0-d551-743e-8a43-ce951d67e656';
  attempt = 'refill76';
} else if (next === 'ON') {
  job = '01a2b66d-8c20-7dcb-8469-063c3f07c285';
  attempt = 'refill76next';
}
const syntheticEmail = response ? job + '@' + 'b'.repeat(23) + '.example.com'
  : `trial${size}+^_~!#$%&`.padEnd(64, 'a') + '@' + 'b'.repeat(62) + '.example.com';
let zpl = renderTrialLabelZpl({ markerMm: Number(size), syntheticEmail });
if (response) {
  // Number the first 36-character line and ask for exactly its data.
  const field = '^FH_^FD' + [...job].map(c => '_' + c.charCodeAt(0).toString(16).toUpperCase()).join('') + '^FS';
  if (!zpl.includes(field)) throw new Error('Missing trial job field');
  zpl = zpl.replace(field, `^FN1^FS^FN1^FD${job}^FS^FH_^HV1,36,JOB[,]_0D_0A,L^FS`);
}
writeFileSync(destination, `#define JOB "${job}"
#define ATTEMPT "${attempt}"
#define LABEL ${JSON.stringify(zpl)}
`);
