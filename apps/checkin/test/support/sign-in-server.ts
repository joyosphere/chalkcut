import { execFileSync } from 'node:child_process'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import type { TestContext } from 'node:test'
import type pg from 'pg'
import { readConfig } from '../../server/src/config.ts'
import { installHttp } from '../../server/src/http.ts'

// CI runs this file directly. Compile Nest decorators once, even on a clean checkout.
execFileSync('npm', ['run', 'build:server', '-w', '@chalkcut/checkin'], { cwd: new URL('../../../../', import.meta.url), stdio: 'inherit' })
const { buildCheckinApp }: typeof import('../../server/src/app.js') =
  await import(new URL('../../server/.build/checkin/server/src/app.js', import.meta.url).href)

export async function serve(t: TestContext, dist: string, mode: 'dev' | 'disabled') {
  // Only the database is a stand-in: one known member and the hashes written by the real session issuer.
  const sessions = new Set<string>()
  const db = { query: async (sql: string, [key, , , issuedHash]: string[] = []) => {
    if (sql.includes('INSERT INTO sessions')) sessions.add(issuedHash)
    else if (sql.includes('FROM auth_identities') || (sql.includes('FROM sessions') && sessions.has(key))) return { rows: [{ user_id: 'm' }] }
    return { rows: [] }
  } } as unknown as pg.Pool
  const config = readConfig({ PUBLIC_ORIGIN: 'https://localhost', DATABASE_URL: 'postgres://localhost/test', STICKER_CODES: '["A1"]', AUTH_MODE: mode })
  const app = await buildCheckinApp(config, db, async () => { throw Error('unexpected Google discovery') })
  t.after(() => app.close())
  const server = app.getHttpAdapter().getInstance()
  await installHttp(server, dist, db)
  await app.init()
  await server.ready()
  // WebKit requires HTTPS for the real Secure cookie. Serve the Fastify routes directly over TLS.
  const pem = execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', process.platform === 'darwin' ? '/dev/stdout' : '-'], { stdio: ['ignore', 'pipe', 'ignore'] })
  const tls = https.createServer({ key: pem, cert: pem }, server.routing)
  t.after(() => { tls.closeAllConnections(); tls.close() })
  await new Promise<void>(resolve => tls.listen(0, '127.0.0.1', resolve))
  return `https://127.0.0.1:${(tls.address() as AddressInfo).port}`
}
