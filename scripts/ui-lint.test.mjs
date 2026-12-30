import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'

const violations = [
  ...['style', 'styleVariants', 'globalStyle'].map(name => ({
    name, category: 'lint/style/noRestrictedImports',
    source: `import { ${name} as direct } from '@vanilla-extract/css'; export { direct };`,
  })),
  { name: 'var string', category: 'plugin', source: "export const color = 'var(--raw)';" },
  { name: 'var template', category: 'plugin', source: `const raw = 'raw'; export const color = \`var(--\${raw})\`;` },
]

for (const dir of ['apps/web/src', 'apps/checkin/src/features', 'apps/clip-library/src/features', 'packages/ui/src/components']) {
  for (const { name, category, source } of [...violations, {
    name: 'contract token', category: null,
    source: "import { tokens } from '@chalkcut/ui/tokens'; export const color = tokens.color.text;",
  }]) {
    test(`${dir}: ${name}`, t => {
      const temp = mkdtempSync(`${dir}/fixture-`)
      t.after(() => rmSync(temp, { recursive: true }))
      const path = `${temp}/example.css.ts`
      writeFileSync(path, source)
      const result = spawnSync('biome', ['lint', '--reporter=json', path], { encoding: 'utf8' })
      const { diagnostics } = JSON.parse(result.stdout)
      assert.equal(result.status, category ? 1 : 0, result.stdout + result.stderr)
      if (category) assert.ok(diagnostics.some(d => d.category === category && d.severity === 'error'), result.stdout)
      else assert.deepEqual(diagnostics, [])
    })
  }
}
