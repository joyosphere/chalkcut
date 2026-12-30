import { style } from '@chalkcut/ui/style'
import { entry as t } from '@chalkcut/ui/themes/checkin'
import { tokens } from '@chalkcut/ui/tokens'

export const page = style({ margin: t.zero, backgroundColor: t.frame, color: tokens.color.text })
export const checking = style({ display: 'grid', height: '100dvh', placeItems: 'center', font: t.dialog })
export const tablet = style({
  height: '100dvh', boxSizing: 'border-box', padding: t.outer, overflow: 'hidden', isolation: 'isolate',
  backgroundColor: t.canvas, display: 'grid', gridTemplateRows: 'auto minmax(0,1fr) auto',
})
export const header = style({
  display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: t.notice.actionGap, zIndex: 1,
})
export const tabletLogo = style({ width: 'min(36vw,33vh)', marginRight: 'auto' })
export const revisit = style({
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 44, minHeight: 44, flexShrink: 0,
  font: t.notice.secondary, color: tokens.color.text, backgroundColor: 'transparent', borderWidth: 0, padding: t.zero,
  textDecorationLine: 'underline', textDecorationColor: tokens.color.accent, textUnderlineOffset: 5, cursor: 'pointer',
  ':hover': { color: tokens.color.accent },
  ':focus-visible': { outlineWidth: 3, outlineStyle: 'solid', outlineColor: tokens.color.accent, outlineOffset: 3 },
})
export const micro = style({ display: 'block', font: t.tabletMono, letterSpacing: t.tracked })
export const scene = style({ position: 'relative' })
export const orbit = style({
  position: 'absolute', top: t.zero, right: t.tabletOrbitX,
  width: 'min(114vw,calc(45vw + 49dvh))', aspectRatio: '1', borderRadius: t.circle, overflow: 'hidden', backgroundColor: t.photo,
  '::after': { content: '""', position: 'absolute', inset: t.zero, backgroundImage: t.vignette },
  '@media': { '(min-aspect-ratio: 1/1)': { right: t.landscapeOrbitX } },
})
export const hero = style({
  position: 'absolute', bottom: t.baseline, margin: t.zero, font: t.hero, letterSpacing: t.tight, textShadow: t.shadow,
})
export const footer = style({ position: 'relative', zIndex: 1, display: 'flex', justifyContent: 'flex-end' })
export const tabletCopy = style({
  position: 'absolute', bottom: t.tabletCopyY,
  left: t.zero, width: '32vw', borderTopWidth: 1, borderTopStyle: 'solid', borderTopColor: t.line, padding: t.copySpace,
})
export const instruction = style({ display: 'block', font: t.instruction, letterSpacing: t.tight, marginTop: t.labelGap })
export const seal = style({ position: 'relative', width: 'min(58.24vw,45.5dvh)', aspectRatio: '180 / 140', transform: 'translateX(2vmin)' })
export const hold = style({ display: 'block', width: '100%' })
export const qr = style({ position: 'absolute', left: t.qrX, top: t.qrY, width: '35%' })
export const mobile = style({
  position: 'relative', isolation: 'isolate', marginInline: 'auto', overflow: 'hidden',
  width: 'min(100%,calc(100svh * 390 / 844))', aspectRatio: '390 / 844', containerType: 'inline-size', backgroundColor: t.chrome,
})
export const loginHeader = style({
  position: 'absolute', left: t.rail, right: t.rail, top: t.zero, height: t.headingY, minHeight: 56, zIndex: 1,
  display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: t.notice.actionGap,
  '@container': { '(max-width: 9rem)': { right: t.cap } },
})
export const logo = style({
  position: 'absolute', width: '31%', top: t.cap, left: t.rail,
  selectors: { [`${loginHeader} &`]: { position: 'static', width: '36%', minWidth: 0 } },
})
export const aperture = style({ position: 'absolute', inset: t.photoInset, clipPath: 'url(#checkin-aperture)', backgroundColor: t.photo })
export const title = style({ position: 'absolute', top: t.headingY, left: t.rail, right: t.footer })
export const eyebrow = style({ display: 'block', font: t.eyebrow, letterSpacing: t.tracked, color: tokens.color.accent, marginBottom: t.labelGap })
export const mobileTitle = style({ margin: t.zero, font: t.mobileTitle, letterSpacing: t.tight })
export const caption = style({ position: 'absolute', margin: t.zero, left: t.rail, bottom: t.footer, width: '45%', font: t.caption })
export const gymCaption = style({
  '@container': { '(max-width: 16rem)': {
    font: t.notice.body, width: '86%', transform: 'translateY(-40cqw)', backgroundColor: t.chrome, overflowWrap: 'anywhere',
  } },
})
export const orb = style({
  position: 'absolute', bottom: t.cap, right: t.cap, width: '38%', aspectRatio: '1.08', minWidth: 44, minHeight: 44,
  backgroundColor: t.button, borderWidth: 0, borderRadius: t.orb, display: 'grid', placeItems: 'center', cursor: 'pointer',
  ':focus-visible': { outlineWidth: 3, outlineStyle: 'solid', outlineColor: tokens.color.accent, outlineOffset: 3 },
})
export const google = style({ width: '36%' })
export const cancel = style({
  position: 'fixed', top: 'auto', bottom: t.dialogInset, width: 'min(calc(100% - 32px),440px)', boxSizing: 'border-box',
  marginBlock: t.zero, marginInline: 'auto', padding: t.dialogPadding, backgroundColor: t.photo, color: tokens.color.text,
  borderWidth: 1, borderStyle: 'solid', borderColor: t.line, borderTopWidth: 3, borderTopColor: tokens.color.accent, maxHeight: '75dvh', overflow: 'auto', font: t.dialog,
  '::backdrop': { backgroundColor: t.backdrop },
})
export const checkinText = style({
  font: t.notice.body, maxWidth: 'none', overflowWrap: 'anywhere', scrollPadding: t.notice.scroll,
  selectors: { [`${cancel}&:not([open])`]: { display: 'block', visibility: 'hidden' } },
})
export const gymContext = style({ display: 'block', font: t.notice.context, letterSpacing: t.tracked, color: tokens.color.accent })
export const cancelTitle = style({
  font: t.dialogTitle, marginBlock: t.labelGap, letterSpacing: t.tight,
  selectors: { [`${checkinText} &`]: { font: t.notice.heading } },
  ':focus': { outlineWidth: 3, outlineStyle: 'solid', outlineColor: tokens.color.accent, outlineOffset: 3 },
})
export const cancelCopy = style({ margin: t.zero })
export const retry = style({
  backgroundColor: t.button, color: t.chrome, padding: t.retryPadding, minHeight: 44, marginTop: t.retryGap,
  borderWidth: 0, font: t.retryText, cursor: 'pointer',
  selectors: { [`${checkinText} &`]: { font: t.notice.primary, maxWidth: '100%' } },
  ':focus': { outlineWidth: 3, outlineStyle: 'solid', outlineColor: tokens.color.accent, outlineOffset: 3 },
})
