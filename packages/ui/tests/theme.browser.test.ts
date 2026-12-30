import { afterEach, expect, test } from 'vitest'
import { page } from 'vitest/browser'
import axe from 'axe-core'
import { checkin } from '@chalkcut/ui/themes/checkin'
import { library } from '@chalkcut/ui/themes/library'
import { panel } from '../../../apps/web/src/panel.css'

afterEach(() => document.body.replaceChildren())

for (const [theme, className, ink] of [
  ['checkin', checkin, 'rgb(245, 245, 238)'], ['library', library, 'rgb(250, 251, 247)'],
]) {
  function mount() {
    const root = document.createElement('main')
    root.className = className
    document.body.append(root)
    return root
  }

  test(`${theme} resolves semantic styles`, () => {
    const sample = mount().appendChild(document.createElement('section'))
    sample.className = panel
    expect(getComputedStyle(sample).color).toBe(ink)
    expect(getComputedStyle(sample).paddingInlineStart).toBe('16px')
  })

  for (const tag of ['dialog', 'popover']) {
    test(`${theme} reaches top-layer ${tag}`, async () => {
      const root = mount()
      const overlay = tag === 'dialog' ? document.createElement('dialog') : document.createElement('div')
      root.append(overlay)
      overlay.textContent = '안내'
      overlay.className = panel
      overlay.setAttribute('aria-label', '안내')
      if (overlay instanceof HTMLDialogElement) overlay.showModal()
      else { overlay.popover = 'auto'; overlay.showPopover() }
      expect(overlay.matches(tag === 'dialog' ? ':modal' : ':popover-open')).toBe(true)
      expect(getComputedStyle(overlay).color).toBe(ink)
      expect((await axe.run(overlay)).violations.map(v => v.id)).toEqual([])
    })
  }

  test(`${theme} panel pixels`, async () => {
    const frame = mount()
    // Capture the surrounding pixels too: outlines extend beyond the element box.
    frame.style.padding = '8px'
    frame.setAttribute('aria-label', '스타일 표본')
    const sample = frame.appendChild(document.createElement('section'))
    sample.className = panel
    sample.textContent = 'UI'
    await expect.element(page.getByLabelText('스타일 표본')).toMatchScreenshot()
  })
}
