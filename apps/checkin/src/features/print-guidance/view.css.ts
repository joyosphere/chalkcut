import { style } from '@chalkcut/ui/style'
import { entry } from '@chalkcut/ui/themes/checkin'
import { tokens } from '@chalkcut/ui/tokens'

const p = entry.print
export const page = style({ margin: entry.zero, backgroundColor: p.wall, color: tokens.color.text, font: p.body, overflowWrap: 'anywhere' })
export const main = style({
  boxSizing: 'border-box', display: 'flex', flexDirection: 'column', maxWidth: 560,
  minHeight: '100svh', margin: 'auto', padding: p.inset, gap: p.gap,
})
export const header = style({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: p.headerGap, font: p.header })
export const logo = style({ width: '43%', maxWidth: 180 })
export const content = style({ display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'center', gap: p.gap, containerType: 'inline-size' })
export const title = style({ margin: entry.zero, font: p.title, letterSpacing: p.tracking, textWrap: 'balance' })
export const printer = style({ position: 'relative', margin: entry.zero, width: 'min(78%,38svh)', aspectRatio: '1', alignSelf: 'center', background: p.printer })
export const photo = style({
  position: 'relative', flex: 'auto', minHeight: '36cqw', maxHeight: '110cqw', overflow: 'hidden',
  filter: 'grayscale(1)', borderRadius: entry.successRadius,
})
export const image = style({ position: 'absolute', width: '100%', height: '100%', objectFit: 'cover' })
export const copy = style({ margin: entry.zero, textWrap: 'balance' })
export const check = style({ marginTop: p.copyGap, color: p.muted })
export const clips = style({
  display: 'grid', placeItems: 'center', textDecorationLine: 'none', textAlign: 'center', padding: p.buttonInset,
  boxSizing: 'border-box', backgroundColor: tokens.color.accent, color: entry.notice.ink, font: p.button, minHeight: 66,
})
export const help = style({ background: entry.notice.wall })
export const wordmark = style({ width: 'clamp(88px,26vw,118px)', marginBottom: p.logoGap })
export const desk = style({ maxWidth: '10ch' })
export const warning = style({ width: 'min(62vw,37svh,320px)', margin: 'auto' })
export const mark = style({
  position: 'absolute', top: p.top, right: p.right, width: '22%', textAlign: 'center',
  color: p.wall, background: entry.notice.paper, rotate: '8deg', font: p.mark,
})
export const hold = style({ position: 'relative', width: 'min(62vw,37svh,320px)', aspectRatio: '1', margin: 'auto' })
export const nfc = style({
  position: 'absolute', left: entry.zero, bottom: p.top, rotate: '-9deg', font: p.button,
  color: p.wall, background: tokens.color.accent, padding: entry.notice.secondaryInset,
})
export const returning = style({ minHeight: '35svh' })
export const returnTitle = style({ '@media': { '(max-width: 360px)': { font: entry.hero } } })
