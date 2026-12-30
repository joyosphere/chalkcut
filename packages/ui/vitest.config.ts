import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin'

export default defineConfig({
  plugins: [vanillaExtractPlugin()],
  test: {
    include: ['packages/ui/tests/*.browser.test.ts'],
    browser: {
      enabled: true, headless: true, provider: playwright(),
      instances: [{ browser: 'chromium' }, { browser: 'webkit' }],
      expect: { toMatchScreenshot: {
        screenshotDirectory: '.ui-screenshots',
        comparatorOptions: { allowedMismatchedPixels: 0, threshold: 0, includeAA: true },
      } },
    },
  },
})
