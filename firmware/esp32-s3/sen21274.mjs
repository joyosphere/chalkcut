import { createHash, randomBytes } from 'node:crypto';

// ST AN4911 §3: 8-byte CC, free RF read, no RF write, (8192 - 8) / 8 units.
const cc = [0xe2, 0x43, 0, 1, 0, 0, 0x03, 0xff];
const host = 'tap.invalid/';
const trialId = /^[a-z0-9]+$/;

export function encodeTrial(id) {
  // One-byte TLV length covers up to 254 bytes including the header and URI code.
  if (typeof id !== 'string' || id.length > 254 - 5 - host.length || !trialId.test(id)) {
    throw new RangeError('invalid trial ID');
  }
  const suffix = Buffer.from(host + id);
  const payloadLength = 1 + suffix.length;
  return Uint8Array.of(...cc, 0x03, 4 + payloadLength,
    0xd1, 1, payloadLength, 0x55, 0x04, ...suffix, 0xfe);
}

function readAddress(image) {
  if (!cc.every((byte, i) => image[i] === byte)) return null;
  const [type, length, flags, typeLength, payloadLength, uri, scheme] = image.subarray(cc.length);
  if (type !== 0x03 || length === 0xff || image.length !== cc.length + 2 + length + 1 ||
      image.at(-1) !== 0xfe) return null;
  if (flags !== 0xd1 || typeLength !== 1 || payloadLength + 4 !== length ||
      uri !== 0x55 || scheme !== 0x04) return null;
  const suffix = Buffer.from(image.subarray(cc.length + 7, -1)).toString('latin1');
  if (!suffix.startsWith(host) || !trialId.test(suffix.slice(host.length))) return null;
  return 'https://' + suffix;
}

export function createTag() {
  let image = new Uint8Array();
  return {
    station: {
      // A replacement never inherits the unwritten tail of the previous image.
      write(bytes) {
        image = bytes instanceof Uint8Array ? new Uint8Array(bytes) : new Uint8Array();
      },
    },
    phone: {
      read() { return readAddress(image); },
      bytes() { return image.slice(); },
      write() { return false; },
    },
  };
}

// One isolated run. Keep earlier reports for phones that open their notification late.
export function createBootContact({ station, gym, now = Date.now }) {
  const tag = createTag();
  const held = new Map();
  const reports = new Map();
  return {
    press(phone) {
      if ((phone !== 'A' && phone !== 'B') || held.has(phone)) return;
      const touchedAt = now();
      const token = randomBytes(32).toString('hex');
      tag.station.write(encodeTrial(token));
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const { promise, resolve } = Promise.withResolvers();
      reports.set(tokenHash, promise);
      held.set(phone, { tokenHash, touchedAt, resolve });
      if (held.size > 1) {
        for (const contact of held.values()) contact.overlap = true;
      }
      return { phone, address: tag.phone.read() };
    },
    release(phone, confirmed) {
      if (!held.has(phone)) return;
      const { tokenHash, touchedAt, overlap, resolve } = held.get(phone);
      const evidence = overlap ? 'overlap' : (confirmed === true ? 'confirmed' : 'unconfirmed');
      resolve(Object.freeze({ station, gym, tokenHash, touchedAt, evidence }));
      held.delete(phone);
    },
    async readContact(tokenHash, signal) {
      const report = reports.get(tokenHash);
      if (!report || signal?.aborted) return;
      if (!signal) return report;
      const { promise, resolve } = Promise.withResolvers();
      const cancel = () => resolve(undefined);
      signal.addEventListener('abort', cancel);
      try {
        return await Promise.race([report, promise]);
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
  };
}

if (import.meta.main) {
  const { station, phone } = createTag();
  station.write(encodeTrial('a'));
  const first = phone.read();
  if (!first || first !== phone.read()) throw new Error('first read failed');
  console.log('tap 1: HTTPS, repeat unchanged');
  station.write(encodeTrial('second'));
  const second = phone.read();
  if (!second || first === second) throw new Error('update failed');
  console.log('tap 2: HTTPS, address changed');
}
