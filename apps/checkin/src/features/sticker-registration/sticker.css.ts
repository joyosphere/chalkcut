import { style, styleVariants } from '@chalkcut/ui/style'
import { entry as t } from '@chalkcut/ui/themes/checkin'
import { tokens } from '@chalkcut/ui/tokens'

export const mobile = style({ position: 'relative', isolation: 'isolate', marginInline: 'auto', overflow: 'hidden', width: 'min(100%,calc(100svh * 390 / 844))', aspectRatio: '390 / 844', containerType: 'inline-size', backgroundColor: t.chrome })
export const logo = style({ position: 'absolute', width: '31%', top: t.cap, left: t.rail })
export const heading = style({ position: 'absolute', top: t.scanHead, left: t.rail, right: t.rail })
export const title = style({ marginBlock: t.labelGap, marginInline: t.zero, font: t.scanHeading, letterSpacing: t.tight })
export const venue = style({ display: 'block', font: t.eyebrow, letterSpacing: t.tracked, color: tokens.color.accent })
export const window = style({ position: 'absolute', inset: t.scanWindow, borderRadius: t.scanRadius, overflow: 'hidden', backgroundColor: t.photo, display: 'grid', placeItems: 'center' })
export const video = style({ width: '100%', height: '100%', objectFit: 'cover' })
export const corners = style({ position: 'absolute', width: '57cqw', aspectRatio: '1', backgroundImage: t.scanCorners, backgroundRepeat: 'no-repeat', pointerEvents: 'none' })
export const footer = style({ position: 'absolute', left: t.rail, right: t.rail, bottom: t.scanFoot })
export const note = style({ borderTopWidth: 1, borderTopStyle: 'solid', borderTopColor: t.line, paddingTop: t.labelGap, margin: t.zero, font: t.scanNote })
export const button = style({ minHeight: 44, font: t.retryText, padding: t.retryPadding, marginTop: t.labelGap, color: t.chrome, backgroundColor: t.button, borderWidth: 0, cursor: 'pointer', ':focus-visible': { outlineWidth: 3, outlineStyle: 'solid', outlineColor: tokens.color.accent, outlineOffset: 3 } })

const n = t.notice
const large = '(max-width: 17rem)'
export const dialog = style({
  position: 'fixed', top: 'auto', bottom: t.zero, marginBlock: t.zero, marginInline: 'auto',
  boxSizing: 'border-box', width: n.column, maxWidth: 'none', maxHeight: '84dvh', padding: n.inset,
  overflow: 'auto', overscrollBehavior: 'contain', scrollPadding: n.scroll, overflowWrap: 'anywhere',
  containerType: 'inline-size', background: n.wall, borderWidth: 0, boxShadow: n.edge, color: n.copy, font: n.body,
  '::backdrop': { backgroundColor: n.veil },
  // Measure before showModal so the first focus is also the reading start.
  selectors: { '&:not([open])': { display: 'block', visibility: 'hidden' } },
})
export const context = style({
  display: 'block', font: n.context, letterSpacing: t.tracked, color: tokens.color.accent,
  '::before': { content: '""', display: 'inline-block', width: '.36em', height: '1em', marginRight: n.warningGap, background: n.warning, transform: 'skew(-9deg)' },
})
const paper = {
  content: '""', position: 'absolute', zIndex: -1, inset: t.zero, pointerEvents: 'none',
  background: n.paper, clipPath: n.tear,
} satisfies NonNullable<Parameters<typeof style>[0]['::before']>
export const dialogTitle = style({
  position: 'relative', isolation: 'isolate', width: 'fit-content', boxSizing: 'border-box',
  margin: n.titleMargin, padding: n.titleInset, font: n.heading, letterSpacing: n.tracking,
  color: n.error, textWrap: 'balance',
  '::before': { ...paper, rotate: '-1.4deg', animation: n.motion },
  ':focus-visible': { outlineWidth: 3, outlineStyle: 'solid', outlineColor: n.ink, outlineOffset: -8 },
  '@media': { '(prefers-reduced-motion: reduce)': { '::before': { animation: 'none' } } },
  '@container': { [large]: { paddingInline: n.largeInset, '::before': { rotate: 'none' } } },
})
export const literal = style({
  position: 'absolute', clipPath: 'inset(50%)', width: 1, height: 1, overflow: 'hidden',
  '@container': { [large]: { position: 'static', clipPath: 'none', width: 'auto', height: 'auto' } },
})
export const marker = style({ display: 'block', rotate: '-1.4deg', '@container': { [large]: { display: 'none' } } })
export const word = style({ display: 'inline-block' })
export const letter = style({
  display: 'inline-block',
  selectors: {
    '&:nth-child(odd)': { transform: 'translateY(-.6px) rotate(-1.8deg)' },
    '&:nth-child(3n)': { transform: 'translateY(.8px) rotate(2.2deg)' },
    '&:nth-child(5n)': { transform: 'rotate(-1deg)' },
  },
})
export const copy = style({ margin: t.zero, marginTop: n.copyGap, maxWidth: '32ch' })
export const actions = style({ display: 'flex', flexWrap: 'wrap', gap: n.actionGap, marginTop: n.actionMargin, alignItems: 'center' })
const action = {
  position: 'relative', minHeight: 50, maxWidth: '100%', boxSizing: 'border-box', overflowWrap: 'anywhere',
  cursor: 'pointer', background: 'transparent', borderWidth: 0,
  ':focus-visible': { outlineWidth: 3, outlineStyle: 'solid', outlineColor: tokens.color.accent, outlineOffset: 3 },
} satisfies Parameters<typeof style>[0]
export const primary = style({
  ...action, isolation: 'isolate', color: n.ink, padding: n.primaryInset, font: n.primary,
  '::before': { ...paper, rotate: '.6deg' },
  '@container': { [large]: { '::before': { rotate: 'none' } } },
})
export const secondary = style({
  ...action, color: tokens.color.text, padding: n.secondaryInset, font: n.secondary,
  textDecorationLine: 'underline', textUnderlineOffset: 4,
})

export const successPhoto = style({ position: 'absolute', inset: t.successInset, borderRadius: t.successRadius, overflow: 'hidden', backgroundColor: t.photo })
export const successFrame = style({ transitionTimingFunction: 'ease' })
export const status = style({ position: 'absolute', top: t.successStatus, left: t.rail, display: 'flex', alignItems: 'center', gap: t.successGap, font: t.successLabel })
export const successTitle = style({ position: 'absolute', top: t.successTitle, left: t.rail, right: t.rail, margin: t.zero, font: t.successHeading, letterSpacing: t.tight })
export const serif = style({ display: 'block', font: t.successSerif, letterSpacing: t.tight })
export const library = style({ position: 'absolute', right: t.rail, bottom: t.linkBottom, display: 'inline-flex', alignItems: 'center', minHeight: 44, color: tokens.color.text, font: t.successLink })

export const crop = styleVariants<'0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9'>({
  '0': { objectPosition: t.crop51 }, '1': { objectPosition: t.crop50 }, '2': { objectPosition: t.crop48 }, '3': { objectPosition: t.crop48 }, '4': { objectPosition: t.crop42 }, '5': { objectPosition: t.crop46 }, '6': { objectPosition: t.crop60 }, '7': { objectPosition: t.crop45 }, '8': { objectPosition: t.crop50 }, '9': { objectPosition: t.crop61 },
})
export const tickCircle = style({ fill: tokens.color.accent })
export const tickLine = style({ stroke: t.chrome })

export const successLogo = style({ position: 'absolute', width: '32%', top: t.successCap, left: t.rail })
export const tick = style({ width: '4.8cqw', height: '4.8cqw' })
