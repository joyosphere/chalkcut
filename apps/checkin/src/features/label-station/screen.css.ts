import { style } from '@chalkcut/ui/style'
import { entry as t } from '@chalkcut/ui/themes/checkin'
import { tokens } from '@chalkcut/ui/tokens'

const n = t.notice
export const wall = style({ display: 'grid', alignItems: 'center', minHeight: '100dvh', margin: t.zero,
  background: n.wall, color: n.copy, font: n.body, overflowWrap: 'anywhere' })
export const panel = style({ width: 'min(100%, 520px)', boxSizing: 'border-box', marginInline: 'auto', padding: n.inset, containerType: 'inline-size' })
export const title = style({ selectors: { 'main &:not([data-error])': { color: n.ink } } })
export const choice = style({ display: 'flex', alignItems: 'center', minHeight: 50, gap: n.warningGap,
  font: n.secondary, marginTop: n.copyGap, cursor: 'pointer', accentColor: tokens.color.accent,
  ':focus-within': { outlineWidth: 3, outlineStyle: 'solid', outlineColor: tokens.color.accent, outlineOffset: 3 } })
export const action = style({ marginTop: n.actionMargin, ':disabled': { opacity: .55, cursor: 'default' } })
