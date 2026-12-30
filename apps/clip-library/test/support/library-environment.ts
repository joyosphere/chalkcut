import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { BrowserType } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'

const browserModule = (path: string) => `/@fs/${fileURLToPath(new URL(path, import.meta.url))}`

export function libraryEnvironment() {
  let server: ViteDevServer | undefined
  let origin: string | undefined
  let shots: string
  const libraryModule = browserModule('../../src/features/library.tsx')
  const feedModule = browserModule('../fixtures/library-feed.ts')

  function pageFor(browserType: BrowserType) {
    return async (t: TestContext, width = 390, height = 844) => {
      assert.ok(origin, 'Start the library environment before opening a page')
      const browser = await browserType.launch()
      t.after(() => browser.close())
      const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' })
      const page = await context.newPage()
      await page.route('**/api/session', route => route.fulfill({ status: 204 }))
      await page.route('**/api/clips', route => route.fulfill({ json: { clips: [] }, headers: { Date: new Date().toUTCString() } }))
      await page.goto(origin + 'clips')
      await page.getByText('No clips yet.').waitFor()
      return page
    }
  }

  return {
    libraryModule,
    memberFeedModule: browserModule('../../src/features/library/member-clip-feed.ts'),
    clipFeedModule: browserModule('../../src/features/clip-feed.ts'),
    get shots() { return shots },
    async start() {
      const captureRoot = process.env.U3_CAPTURE_DIR || join(tmpdir(), 'chalkcut-u3-captures')
      await mkdir(captureRoot, { recursive: true })
      shots = await mkdtemp(join(captureRoot, 'run-'))
      server = await createServer({ root: fileURLToPath(new URL('../../../web', import.meta.url)), server: { host: '127.0.0.1', port: 0 } })
      await server.listen()
      origin = server.resolvedUrls?.local[0]
      assert.ok(origin, 'Vite must expose a local test URL')
    },
    async close() { await server?.close() },
    pageFor,
    withFeed(browserType: BrowserType) {
      return async (t: TestContext, width?: number, height?: number) => {
        const page = await pageFor(browserType)(t, width, height)
        // The handle is the explicit bridge: callbacks receive this test's feed,
        // without ambient Window properties or captured Node closures.
        const feed = await page.evaluateHandle(async ([library, fixture]) => {
          const { mountLibrary }: typeof import('../../src/features/library') = await import(library)
          const { feed }: typeof import('../fixtures/library-feed') = await import(fixture)
          const instance = feed()
          mountLibrary(document.body, instance.provider)
          return instance
        }, [libraryModule, feedModule])
        return { page, feed }
      }
    },
  }
}
