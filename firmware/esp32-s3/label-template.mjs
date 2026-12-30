import { readFileSync, writeFileSync } from 'node:fs';

// Use the 76 mm response header from label.mjs, including its numbered address line.
const [, , source, destination] = process.argv;
const header = readFileSync(source, 'utf8');
const id = JSON.parse(header.match(/^#define JOB (.+)$/m)[1]);
const label = JSON.parse(header.match(/^#define LABEL (.+)$/m)[1]);
const fields = label.split(/\^FO96,84\^GFA,[^^]+\^FS/);
const [prefix, rest] = fields;
const parts = rest?.split(id);
if (fields.length !== 2 || prefix.includes(id) || parts.length !== 2 ||
    !parts[0].endsWith('^FN1^FS^FN1^FD') || !parts[1].startsWith('^FS^FH_^HV1,36,JOB[,]_0D_0A,L^FS')) {
  throw new Error('Expected one 76 mm marker followed by the numbered job field');
}
const pieces = { prefix, middle: parts[0], suffix: parts[1] };
writeFileSync(destination, Object.entries(pieces).map(([name, value]) =>
  'static const char ' + name + '[] = ' + JSON.stringify(value) + ';\n').join(''));
