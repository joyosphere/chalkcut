import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { request, type RequestOptions } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import type { Pool } from 'pg';
import { trialStationHttps } from '../../nfc-checkin/station-https.js';

const key = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1',
  '-keyout', process.platform === 'darwin' ? '/dev/stdout' : '-'], { stdio: 'pipe' });
const cert = new X509Certificate(key).toString();
export const trialTls = { key, cert };

type Options = { method?: string; headers?: RequestOptions['headers']; body?: string; ca?: string };

export async function loopback(t: TestContext, db: Pool, current: () => unknown, token: string) {
  return listen(t, trialStationHttps(db, current, trialTls), token);
}

export async function listen(t: TestContext, server: ReturnType<typeof trialStationHttps>, token: string) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  const auth = 'Bearer ' + token;
  function send(path: string, options: Options = {}) {
    const { method = 'POST', headers = { authorization: auth }, body = '', ca = cert } = options;
    return new Promise<{ status: number; text: string; cache?: string; type?: string }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method, path, headers, ca, agent: false }, res => {
        let text = '';
        res.setEncoding('utf8').on('data', chunk => { text += chunk; });
        res.on('error', reject).on('end', () => resolve({ status: res.statusCode!, text,
          cache: res.headers['cache-control'], type: res.headers['content-type'] }));
      });
      req.on('error', reject).end(body);
    });
  }
  return { send, server, auth };
}
