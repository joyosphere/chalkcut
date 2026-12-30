import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import type { Locator } from 'playwright'

const jsQR: typeof import('jsqr').default = createRequire(import.meta.url)('jsqr')

export async function readEntranceQr(qr: Locator) {
  const png = await qr.screenshot()
  const { pixels, width, height } = await qr.page().evaluate(async src => {
    const img = new Image()
    img.src = src
    await img.decode()
    const canvas = document.createElement('canvas')
    const { width, height } = img
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) throw Error('no 2D context')
    context.drawImage(img, 0, 0)
    return { width, height, pixels: Array.from(context.getImageData(0, 0, width, height).data) }
  }, 'data:image/png;base64,' + png.toString('base64'))
  const result = jsQR(new Uint8ClampedArray(pixels), width, height)
  assert.ok(result, 'the displayed QR must decode')
  // QR v1 is 21 modules. Each version adds four, plus the quiet zone on both sides.
  const modules = 17 + 4 * result.version + 8
  const border = Math.floor(4 * Math.min(width, height) / modules)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (Math.min(x, y, width - 1 - x, height - 1 - y) < border)
      assert.ok(pixels[4 * (y * width + x) + 1] > 150, `dark pixel in QR margin at ${x},${y}`)
  }
  return result.data
}
