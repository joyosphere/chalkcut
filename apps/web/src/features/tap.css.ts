import { style } from '@chalkcut/ui/style'
import { entry } from '@chalkcut/ui/themes/checkin'
import { tokens } from '@chalkcut/ui/tokens'

const { print: p, tap } = entry
export const main = style({
  boxSizing: 'border-box', display: 'flex', flexDirection: 'column', minHeight: '100svh', padding: p.inset, gap: p.gap,
  backgroundColor: p.wall, font: p.body, overflowWrap: 'anywhere',
  '@media': { '(min-width:1024px) and (pointer:fine)': { maxWidth: 560, marginInline: 'auto' } },
})
export const header = style({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: p.headerGap, font: p.header })
export const logo = style({ width: '43%', maxWidth: 180 })
export const content = style({ display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'center', gap: p.gap, containerType: 'inline-size' })
export const photo = style({ flex: 'auto', minHeight: '36cqw', maxHeight: '110cqw', borderRadius: entry.home.crop, background: entry.home.photo, filter: 'grayscale(1)' })
export const alert = style({ margin: entry.zero, color: tokens.color.accent })
export const title = style({ margin: entry.zero, font: p.title, letterSpacing: p.tracking, textWrap: 'balance' })
export const station = style({ position: 'relative', width: 'min(78%,38svh)', aspectRatio: '1', alignSelf: 'center', marginLeft: tap.offset })
export const hold = style({ position: 'absolute', width: '100%', height: '100%', objectFit: 'contain' })
export const phone = style({ position: 'absolute', width: '40%', left: tap.phoneLeft, top: tap.phoneTop, rotate: '14deg' })
export const screen = style({ fill: p.wall })
export const mark = style({
  position: 'absolute', left: tap.left, bottom: tap.bottom, backgroundColor: tokens.color.accent, color: p.wall,
  padding: tap.inset, rotate: '-9deg', fontSize: tap.size,
  clipPath: 'polygon(1% 0,99% 0,100% 13%,98% 23%,100% 42%,99% 63%,100% 77%,99% 100%,0 100%,1% 68%,0 46%,2% 19%)',
})
export const copy = style({ margin: entry.zero, textWrap: 'balance' })
export const note = style({ marginTop: p.copyGap, color: p.muted })
