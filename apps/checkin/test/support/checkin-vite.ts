import assert from 'node:assert/strict'
import { mkdtempDisposable } from 'node:fs/promises'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer, type Plugin, type ViteDevServer } from 'vite'

export async function startCheckinServer(t: TestContext, options: { plugins?: Plugin[], preTransformRequests?: boolean } = {}) {
  // Vite replaces optimized dependencies when another server's plugin list changes.
  const cache = await mkdtempDisposable(fileURLToPath(new URL('../../../../node_modules/.vite-checkin-', import.meta.url)))
  let server: ViteDevServer | undefined
  t.after(async () => {
    try { await server?.close() } finally { await cache.remove() }
  })
  server = await createServer({
    root: fileURLToPath(new URL('../../../web', import.meta.url)),
    cacheDir: cache.path,
    plugins: options.plugins,
    server: { host: '127.0.0.1', port: 0, preTransformRequests: options.preTransformRequests },
  })
  await server.listen()
  const url = server.resolvedUrls?.local[0]
  assert.ok(url)
  return { origin: new URL(url).origin, cacheDir: server.config.cacheDir }
}
