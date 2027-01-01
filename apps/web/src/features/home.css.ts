import { style } from '@chalkcut/ui/style'
import { entry as t } from '@chalkcut/ui/themes/checkin'
import { tokens } from '@chalkcut/ui/tokens'

const h = t.home
export const screen = style({
  boxSizing: 'border-box', minHeight: '100svh', display: 'flex', flexDirection: 'column', padding: h.safe,
  backgroundColor: h.wall, font: h.body, overflowWrap: 'anywhere', containerType: 'inline-size',
  '@media': { '(min-width:1024px) and (pointer:fine)': { maxWidth: 540, marginInline: 'auto' } },
})
export const header = style({ display: 'flex', alignItems: 'center', minHeight: 64, padding: h.inset })
export const logo = style({ width: 'clamp(88px,26cqw,118px)' })
export const photo = style({ flex: 1, minHeight: '58cqw', margin: h.inset, borderRadius: h.crop, position: 'relative', overflow: 'hidden', filter: 'grayscale(1)' })
export const climb = style({ objectPosition: 'center 42%' })
export const posterPhoto = style({ background: h.photo })
export const title = style({ font: h.title, letterSpacing: h.tracking, margin: h.titleMargin, textWrap: 'balance' })
export const copy = style({ margin: h.inset })
export const alert = style({ margin: h.inset, marginTop: h.alert, color: tokens.color.accent })
const action = {
  color: t.notice.ink, padding: h.padding, cursor: 'pointer', overflowWrap: 'anywhere',
  ':focus-visible': { textDecorationLine: 'underline', textDecorationThickness: 3, textUnderlineOffset: '.2em' },
} as const
const googleButton = {
  ...action, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: h.gap,
  borderWidth: 0, backgroundColor: t.button, font: h.google,
} as const
export const google = style({ ...googleButton, margin: h.googleMargin })
export const stationGoogle = style({
  ...googleButton, minHeight: 58, marginTop: t.stationLogin.actionGap,
  '@media': { '(max-height:710px)': { marginTop: t.stationLogin.compactActionGap } },
})
export const clips = style({
  ...action, margin: h.clipsMargin, font: h.clips, textDecorationLine: 'none', textAlign: 'center', backgroundColor: tokens.color.accent,
})
export const hold = style({ width: '55%', aspectRatio: '1', margin: 'auto' })
export const last = style({ margin: h.visit, font: h.last })
export const gym = style({ margin: h.gymMargin, font: h.gym })
export const recent = style({ display: 'grid', gridTemplateColumns: '1fr 1fr', minHeight: '54cqw', gap: h.gridGap, flex: 1 })
export const card = style({ position: 'relative', backgroundColor: t.frame })
export const image = style({ position: 'absolute', width: '100%', height: '100%', objectFit: 'cover' })
export const preparing = style({ position: 'absolute', bottom: t.zero, padding: h.badge, font: h.status, backgroundColor: t.canvas })
