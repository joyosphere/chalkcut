import { style } from '@chalkcut/ui/style'
import { clips } from '@chalkcut/ui/themes/library'

const t = clips.empty
// Both a 320px phone at 100% and a 640px column at 200% measure 20rem.
const compact = '(width < 19rem) or ((width >= 480px) and (width < 24rem))'
const paper = { position: 'absolute', background: t.paper, clipPath: t.tear, pointerEvents: 'none' } as const

export const wall = style({
  position: 'relative', isolation: 'isolate', padding: t.wallInset, flex: '1 0 auto', overflowWrap: 'anywhere',
  '::before': {
    content: '""', position: 'absolute', inset: clips.zero, zIndex: -1,
    background: t.bolts, maskImage: t.fade, pointerEvents: 'none',
  },
})
export const start = style({
  position: 'relative', width: '40%', aspectRatio: '180 / 140', marginLeft: t.startOffset, pointerEvents: 'none',
  '@container': { [compact]: { maxWidth: 150 } },
})
export const hold = style({
  position: 'absolute', inset: t.holdInset, transform: 'rotate(10deg)',
  maskImage: t.silhouette, maskSize: 'contain', maskRepeat: 'no-repeat', background: t.hold,
})
export const strip = style({
  ...paper, width: 'min(59%,128px)', height: '21.4%', left: t.stripLeft, top: t.stripTop,
  transform: 'rotate(-58deg)',
})
export const label = style({
  position: 'relative', isolation: 'isolate', boxSizing: 'border-box', width: 'fit-content', maxWidth: 'calc(100% + 12px)',
  margin: t.labelOffset, padding: t.labelInset, font: t.label, letterSpacing: t.tracking, color: t.ink, textWrap: 'balance',
  '::before': { ...paper, content: '""', inset: t.paperInset, zIndex: -1, rotate: '-3deg' },
  '@media': { '(prefers-reduced-motion: no-preference)': { '::before': { animation: t.stick } } },
  '@container': { [compact]: { paddingInline: t.compactInset, '::before': { rotate: 'none' } } },
})
export const marker = style({
  display: 'block', transform: 'rotate(-3deg)',
  '@container': { [compact]: { transform: 'none' } },
})
export const word = style({
  display: 'inline-block',
  selectors: { '&:nth-child(even)': { transform: 'translateY(.5px) rotate(.7deg)' } },
  '@container': { [compact]: { display: 'inline' } },
})
export const letter = style({
  display: 'inline-block',
  selectors: {
    '&:nth-child(3n+1)': { transform: 'translateY(-.7px) rotate(-2deg)' },
    '&:nth-child(4n+2)': { transform: 'translateY(.85px) rotate(2.3deg)' },
    '&:nth-child(5n+3)': { transform: 'rotate(-1.3deg)' },
  },
  '@container': { [compact]: { display: 'inline' } },
})
export const hint = style({
  margin: t.hintOffset, maxWidth: '32ch', textWrap: 'pretty', font: t.hint, color: t.hintInk,
  background: t.shade, boxShadow: t.shadeShadow,
  '@container': { [compact]: { marginRight: t.compactEnd } },
})
