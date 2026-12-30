import { style } from '@chalkcut/ui/style'
import { clips as t } from '@chalkcut/ui/themes/library'
import { tokens } from '@chalkcut/ui/tokens'

export const dialog = style({ padding: t.zero, margin: t.zero, inset: t.zero, width: '100vw', height: '100dvh', maxWidth: 'none', maxHeight: 'none', background: t.black, color: tokens.color.text, borderWidth: 0,
  selectors: { '&[open]': { display: 'grid', placeItems: 'center' } } })
export const film = style({ position: 'relative', lineHeight: t.solid })
export const video = style({ display: 'block', objectFit: 'contain' })
const bar = { position: 'absolute', left: t.zero, right: t.zero, display: 'flex', padding: t.barInset, alignItems: 'center' } as const
export const head = style({ ...bar, top: t.zero, alignItems: 'flex-start', justifyContent: 'space-between', background: t.headShade })
export const details = style({ display: 'grid', gap: t.tileGap })
export const stamp = style({ color: tokens.color.accent, font: t.chip })
export const close = style({ minWidth: 44, minHeight: 44, background: t.glass, color: 'inherit', borderWidth: 0, font: t.body })
export const foot = style({ ...bar, bottom: t.zero, gap: t.chipOffset, font: t.chip, background: t.footShade })
export const transport = style({ width: 60, minHeight: 52, borderWidth: 0, borderRadius: t.hold, background: tokens.color.accent, color: t.canvas, font: t.label })
export const seek = style({ position: 'absolute', width: 44, height: '50%', top: t.seekTop, right: t.seekRight, margin: t.zero, padding: t.zero, appearance: 'none', writingMode: 'vertical-lr', direction: 'rtl', background: 'transparent', touchAction: 'none',
  selectors: {
    '&::-webkit-slider-runnable-track': { width: 8, height: '100%', background: t.ticks },
    '&::-webkit-slider-thumb': { appearance: 'none', width: 12, height: 3, marginLeft: t.tickShift, background: tokens.color.accent },
  } })
export const neighbors = style({ display: 'flex', marginLeft: 'auto' })
