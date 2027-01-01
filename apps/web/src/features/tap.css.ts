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

const s = entry.stationLogin
const compact = '(max-height:710px)'
export const login = style({
  boxSizing: 'border-box', display: 'flex', flexDirection: 'column', minHeight: '100dvh', padding: s.inset,
  backgroundColor: tokens.color.accent, color: p.wall, font: entry.home.body, overflowWrap: 'anywhere',
  '@media': { [compact]: { paddingBottom: s.compactBottom } },
})
export const brand = style({ display: 'flex', alignItems: 'center', minHeight: '9svh' })
export const wordmark = style({ width: 110, filter: 'brightness(0)' })
export const prompt = style({ marginBlock: 'auto' })
export const detectedPhone = style({
  display: 'block', width: '100%', height: '26svh', marginBottom: s.gap,
  '@media': { [compact]: { maxHeight: '23svh' } },
})
export const detected = style({ display: 'flex', alignItems: 'center', gap: entry.home.gap, font: s.status })
export const tick = style({ borderRadius: entry.circle, backgroundColor: p.wall, color: tokens.color.accent })
export const loginTitle = style({
  margin: s.titleMargin, font: s.title, letterSpacing: s.tracking,
  '@media': { [compact]: { fontSize: s.compactTitle } },
})
export const loginCopy = style({
  margin: entry.zero, marginTop: s.gap, textWrap: 'balance', maxWidth: 340,
  '@media': { [compact]: { fontSize: s.compactCopy } },
})
export const alert = style({ margin: entry.zero, marginTop: s.gap, font: entry.home.google })
