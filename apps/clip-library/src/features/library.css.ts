import { style, styleVariants } from '@chalkcut/ui/style'
import { clips as t } from '@chalkcut/ui/themes/library'
import { tokens } from '@chalkcut/ui/tokens'

export const page = style({ margin: t.zero, background: t.backdrop, color: tokens.color.text, font: t.body, colorScheme: 'dark' })
export const shell = style({ containerType: 'inline-size', position: 'relative', width: '100%', maxWidth: 640, height: '100dvh', margin: 'auto', background: t.canvas, display: 'flex', flexDirection: 'column', overflow: 'hidden' })
export const top = style({ flexShrink: 0, height: 64, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: t.rail })
export const logo = style({ display: 'block', width: 'clamp(88px,26cqw,118px)' })
export const heading = style({
  margin: t.zero, padding: t.headingInset, font: t.title, letterSpacing: t.tight,
  selectors: { '[data-empty] > &': { flexShrink: 0, font: t.empty.title, overflowWrap: 'anywhere' } },
})
export const scroll = style({
  overflowY: 'auto', flex: 1, overflowAnchor: 'none', overscrollBehavior: 'contain',
  selectors: {
    '&[data-empty]': { display: 'flex', flexDirection: 'column' },
    '&[data-empty]:focus-visible': { outlineWidth: 3, outlineOffset: -3, outlineStyle: 'solid', outlineColor: tokens.color.accent },
  },
})
export const date = style({ display: 'flex', alignItems: 'center', minHeight: 42, gap: t.chipOffset, margin: t.zero, padding: t.rail, background: t.canvas, font: t.label })
export const count = style({ marginLeft: 'auto', font: t.chip })
export const grid = style({ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: t.tileGap })
export const card = style({ position: 'relative', display: 'grid', placeItems: 'center', overflow: 'hidden', aspectRatio: '4 / 3', padding: t.zero, borderWidth: 0, background: t.canvas, color: tokens.color.text,
  selectors: { '&:first-child': { gridColumn: '1 / -1' }, '&[data-portrait]:not(:first-child)': { gridRow: 'span 2', aspectRatio: '2 / 3' }, '&:disabled': { opacity: 1 }, '&[aria-pressed=true]': { outlineWidth: 2, outlineOffset: -2, outlineStyle: 'solid', outlineColor: tokens.color.accent } } })
export const thumbnail = style({ width: '100%', height: '100%', objectFit: 'cover', selectors: { 'button:disabled &': { opacity: .55 } } })
export const dots = style({ position: 'absolute', font: t.loading, color: tokens.color.accent })
const badgeBase = { position: 'absolute', bottom: t.chipOffset, font: t.chip, background: t.glass, padding: t.chipInset } as const
export const badge = styleVariants<'preparing' | 'ready'>({ preparing: { ...badgeBase, left: t.chipOffset }, ready: { ...badgeBase, right: t.chipOffset, borderRadius: t.chipRadius } })
export const action = style({ minWidth: 44, minHeight: 44, background: 'transparent', color: 'inherit', borderWidth: 0, font: t.label, padding: t.zero })
export const dock = style({ position: 'absolute', zIndex: 1, top: t.dockTop, left: t.zero, right: t.zero })
export const mark = style({ position: 'absolute', top: t.chipOffset, right: t.chipOffset, display: 'grid', placeItems: 'center', width: 22, height: 22, borderRadius: t.round, background: t.glass, color: tokens.color.text,
  selectors: { 'button[aria-pressed=true] &': { background: tokens.color.accent, color: t.canvas } } })
export const tray = style({ flexShrink: 0, padding: t.rail, background: t.canvas })
export const tools = style({ display: 'flex', minHeight: 52, alignItems: 'center', justifyContent: 'space-between' })
export const download = style({ width: '100%', minHeight: 48, display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'transparent', color: 'inherit', borderWidth: 0, padding: t.zero, font: t.downloadLabel })
export const recovery = style({
  position: 'fixed', top: 'auto', bottom: t.zero, marginBlock: t.zero, marginInline: 'auto', boxSizing: 'border-box',
  width: 'min(100%,640px)', maxWidth: 'none', maxHeight: '84dvh', overflow: 'auto', overscrollBehavior: 'contain',
  scrollPadding: t.scrollPadding, overflowWrap: 'anywhere', containerType: 'inline-size', padding: t.sheetInset,
  borderWidth: 0, boxShadow: t.edge, background: t.sheet, color: t.recoveryBodyInk, font: t.recoveryBody,
  selectors: {
    '&:not([open])': { display: 'block', visibility: 'hidden' },
    '&[data-download]': { width: 'min(calc(100% - 32px),440px)', bottom: t.downloadRecoveryInset, maxHeight: '66dvh', borderWidth: 1, borderTopWidth: 3,
      borderColor: t.downloadRecoveryBorder, borderTopColor: tokens.color.accent, borderRadius: tokens.radius.panel, boxShadow: t.downloadRecoveryShadow },
    '&::backdrop': { background: t.veil },
  },
})
export const recoveryContext = style({
  display: 'block', font: t.recoveryContext, color: t.empty.hintInk, letterSpacing: t.recoveryTracking,
  selectors: { '[data-error] &::before': { content: '""', display: 'inline-block', width: '.36em', height: '1em', marginRight: t.warningGap, background: t.warning, transform: 'skew(-9deg)' } },
})
const compact = '(width < 17rem)'
export const recoveryTitle = style({
  position: 'relative', isolation: 'isolate', width: 'fit-content', boxSizing: 'border-box', margin: t.titleMargin,
  padding: t.titleInset, color: t.empty.ink, font: t.recoveryTitle, letterSpacing: t.empty.tracking, textWrap: 'balance',
  selectors: { '[data-error] &': { color: t.error } },
  '::before': { content: '""', position: 'absolute', inset: t.zero, zIndex: -1, background: t.empty.paper, clipPath: t.empty.tear, rotate: '-1.4deg' },
  ':focus-visible': { outlineWidth: 3, outlineOffset: -8, outlineStyle: 'solid', outlineColor: t.empty.ink },
  '@media': { '(prefers-reduced-motion: no-preference)': { '::before': { animation: t.empty.stick } } },
  '@container': { [compact]: { paddingInline: t.empty.compactInset, '::before': { rotate: 'none' } } },
})
export const marker = style({ display: 'block', rotate: '-1.4deg', '@container': { [compact]: { rotate: 'none' } } })
export const recoveryBody = style({ margin: t.copyMargin, maxWidth: '32ch' })
export const recoverAction = style({
  display: 'block', minHeight: 50, maxWidth: '100%', overflowWrap: 'anywhere', marginTop: t.recoveryButtonGap, padding: t.buttonInset,
  borderWidth: 0, font: t.recoveryButtonText, background: tokens.color.text, color: t.canvas,
  ':focus-visible': { outlineWidth: 3, outlineOffset: 3, outlineStyle: 'solid', outlineColor: tokens.color.accent },
})
export const downloadHold = style({ display: 'grid', placeItems: 'center', width: 51, height: 43, borderRadius: t.hold, background: tokens.color.accent, color: t.canvas })
