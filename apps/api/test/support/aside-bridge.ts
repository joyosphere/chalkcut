import { hash, randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { TLSSocket } from 'node:tls';
import type { Plugin } from 'vite';

function connect() {
  if (top !== window) return;
  if (window.opener) sessionStorage.removeItem('aside');
  const launch = location.hash.startsWith('#aside=');
  let key = launch ? location.hash.slice(7) : sessionStorage.getItem('aside');
  if (!key) return;
  if (launch) history.replaceState(null, '', '/');
  let pending: AbortController | undefined;
  function stop() {
    pending?.abort();
    pending = undefined;
    delete document.documentElement.dataset.aside;
  }
  async function listen() {
    if (document.hidden) return stop();
    if (pending || !key) return;
    pending = new AbortController();
    const { signal } = pending;
    try {
      const channel = await fetch('/__aside', {
        method: 'POST', headers: { 'X-Aside': key }, credentials: 'omit', redirect: 'error', signal,
      });
      if (signal.aborted) return;
      if (channel.status === 403 && key === sessionStorage.getItem('aside')) return stop();
      if (!channel.ok) throw Error();
      key = channel.headers.get('X-Aside')!;
      sessionStorage.setItem('aside', key);
      document.documentElement.dataset.aside = 'ready';
      const token = (await channel.text()).trim();
      if (signal.aborted) return;
      stop();
      if (token && !document.hidden) location.replace('/?entrance=nfc#' + token);
    } catch {
      if (signal.aborted) return;
      stop();
      document.documentElement.dataset.aside = 'error';
      console.warn('Aside connection failed.');
    }
  }
  addEventListener('pageshow', listen);
  addEventListener('beforeunload', stop);
  addEventListener('pagehide', stop);
  document.addEventListener('visibilitychange', listen);
}

export function createAsideBridge(tap: () => string) {
  const used = new Set<string>();
  let launch: string | undefined, resume: string | undefined;
  let active: ServerResponse | undefined;
  const plugin: Plugin = {
    name: 'aside-trial',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url !== '/__aside') return next();
        const host = '127.0.0.1:' + req.socket.localPort;
        const authority = req.headers[':authority'] ?? req.headers.host;
        const scheme = (req.socket as TLSSocket).encrypted ? 'https://' : 'http://';
        const key = req.headers['x-aside'];
        if (req.method !== 'POST' || req.socket.remoteAddress !== '127.0.0.1' ||
            req.socket.localAddress !== '127.0.0.1' || authority !== host ||
            req.headers.origin !== scheme + host || !key || (key !== launch && key !== resume))
          return void res.writeHead(403).end();
        launch = undefined;
        resume ??= randomUUID();
        active?.end();
        active = res;
        res.once('close', () => { if (active === res) active = undefined; });
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'X-Aside': resume });
        res.write('\n');
      });
    },
    transformIndexHtml() {
      return [{ tag: 'script', children: '(' + connect.toString() + ')()', injectTo: 'head-prepend' }];
    },
  };
  return {
    plugin,
    pair() {
      active?.end();
      active = undefined;
      resume = undefined;
      launch = randomUUID();
      return '/#aside=' + launch;
    },
    line(text: string) {
      if (text !== 'CHALKCUT_TAP' || !active || active.destroyed) return;
      const token = tap();
      if (!/^[0-9a-f]{64}$/.test(token)) return;
      const id = hash('sha256', token);
      if (used.has(id)) return;
      used.add(id);
      active.end(token);
      active = undefined;
    },
  };
}
