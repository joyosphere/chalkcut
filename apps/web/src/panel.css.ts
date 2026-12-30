import { style } from '@chalkcut/ui/style'
import { tokens } from '@chalkcut/ui/tokens'

export const panel = style({
  color: tokens.color.text, background: tokens.color.surface, padding: tokens.space.inset,
  borderRadius: tokens.radius.panel, fontFamily: tokens.font.body,
  outlineColor: tokens.color.accent, outlineStyle: 'solid', outlineWidth: 2, outlineOffset: -2,
})
