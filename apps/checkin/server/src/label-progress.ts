import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { queueSticker } from './queue-sticker.js';

type Queue = Parameters<typeof queueSticker>;
const pending = (id: string) => `${id}:${createHash('sha256').update(id).digest('hex')}`;

export function labelProgress(directory: string, active: () => boolean, device: Queue[0], test?: Queue[3]) {
  const file = join(directory, 'progress');
  function save(value: string) {
    if (!active()) throw Error();
    writeFileSync(`${file}.next`, value, { mode: 0o600, flag: 'wx', flush: true });
    renameSync(`${file}.next`, file);
    const fd = openSync(directory, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }

  function initialize(printerAndQueueChecked: boolean) {
    if (!active() || printerAndQueueChecked !== true) throw Error();
    mkdirSync(directory, { mode: 0o700 });
    save('ready');
  }

  function read() {
    if (!active()) throw Error();
    const state = readFileSync(file, 'utf8');
    if (state === 'ready') return { action: 'print' };
    if (state === 'check') return { action: 'confirm' };
    const id = state.slice(0, 36);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
        state !== pending(id)) throw Error();
    return { action: 'retry', id };
  }

  async function perform(action: string) {
    const current = read();
    if (action !== current.action) throw Error();
    if (action === 'confirm') { save('ready'); return 'ready'; }
    const requestId = current.id ?? randomUUID();
    if (!current.id) save(pending(requestId));
    let confirmedRefusal = false;
    const result = await queueSticker(device, { gym: 'theclimb-seongsu', requestId }, async () => {
      if (read().id !== requestId) return false;
      save('check');
      return true;
    }, test, () => { confirmedRefusal = true; });
    if (confirmedRefusal || result === 'not_ready') {
      const lookedUp = result === 'conflict' || result === 'exhausted';
      if (read().id !== requestId) throw Error();
      // A refusal before lookup says nothing about an earlier unanswered attempt.
      if (!current.id || lookedUp) save('ready');
    }
    return result;
  }
  return { initialize, action: () => read().action, perform };
}
