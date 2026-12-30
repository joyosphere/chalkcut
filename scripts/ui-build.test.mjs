import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = name => readFileSync(new URL('../apps/web/dist/' + name, import.meta.url), 'utf8')
const entry = JSON.parse(read('.vite/manifest.json'))['index.html']
const css = (entry.css ?? []).map(read).join('')
assert.match(css, /#f5f5ee/i, 'checkin text token must survive the app build')
assert.doesNotMatch(css, /#fafbf7/i, 'library text token must be absent')
const sources = JSON.parse(read(entry.file + '.map')).sources
assert.ok(!sources.some(p => /node_modules\/(?:\.vite\/.*)?@vanilla-extract\//.test(p)), 'no style runtime in JS')
