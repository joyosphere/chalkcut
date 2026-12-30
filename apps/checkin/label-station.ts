import { fileURLToPath } from 'node:url'
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin'
import { build } from 'vite'

const { startLabelStation }: typeof import('./server/src/label-station.js') =
  await import(new URL('./server/.build/checkin/server/src/label-station.js', import.meta.url).href)

async function page() {
  const path = (name: string) => fileURLToPath(new URL(name, import.meta.url))
  const result = await build({ configFile: false, envDir: false, publicDir: false, root: path('../web/public'),
    logLevel: 'error', plugins: [vanillaExtractPlugin()], build: { write: false,
      lib: { entry: path('./src/features/label-station/screen.tsx'), formats: ['es'], fileName: 'station' } } })
  const [bundle] = Array.isArray(result) ? result : [result]
  if (!('output' in bundle)) throw Error()
  const js = bundle.output.find(part => part.type === 'chunk'), css = bundle.output.find(part => part.type === 'asset')
  if (!js || !css) throw Error()
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>ChalkCut · Label station</title>
    <style>${css.source}</style><body><script type="module">${js.code}</script></body></html>`
}
let screen = ''
export async function launch(mode: string, env: NodeJS.ProcessEnv, test?: Parameters<typeof startLabelStation>[2]) {
  if (mode !== 'install-checked' && mode !== 'start') throw Error()
  const device = { token: env.STICKER_PRINTER_TOKEN ?? '', queue: env.STICKER_QUEUE ?? '',
    modelConfirmed: env.STICKER_MODEL_CONFIRMED === 'yes', confirmedStock: env.STICKER_STOCK ?? '' }
  if (mode === 'start') screen ||= await page()
  return startLabelStation(device, mode === 'start' ? screen : '', test, mode)
}

if (import.meta.main) {
  try {
    const server = await launch(process.argv.slice(2).join(' '), process.env)
    console.info(server.listening ? 'http://127.0.0.1:17846/' : 'Station installed.')
  } catch { console.error('Station unavailable. Check installation and progress.'); process.exitCode = 1 }
}
