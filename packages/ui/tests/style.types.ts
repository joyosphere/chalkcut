import { style, styleVariants } from '@chalkcut/ui/style'
import { tokens } from '@chalkcut/ui/tokens'

type Status = 'pending' | 'ready'
style({ aspectRatio: '9 / 16', color: tokens.color.text, background: tokens.color.surface,
  paddingInline: tokens.space.inset, borderRadius: tokens.radius.panel, fontFamily: tokens.font.body,
  selectors: { '&:focus': { outlineColor: tokens.color.accent } } })
styleVariants<Status>({ pending: { color: 'inherit' }, ready: { background: 'transparent' } })

// @ts-expect-error raw color
style({ color: '#fff' })
// @ts-expect-error background shorthand
style({ background: '#123' })
// @ts-expect-error raw gradient
style({ backgroundImage: 'linear-gradient(red, blue)' })
// @ts-expect-error logical spacing
style({ paddingInline: '2rem' })
// @ts-expect-error gap shorthand
style({ gap: 12 })
// @ts-expect-error raw font
style({ font: 'bold 12px sans-serif' })
// @ts-expect-error radius
style({ borderTopLeftRadius: 4 })
// @ts-expect-error border shorthand embeds a color
style({ border: '1px solid red' })
// @ts-expect-error pseudo selector
style({ ':hover': { color: 'red' } })
// @ts-expect-error nested selector inside a media query
style({ '@media': { print: { selectors: { '& span': { margin: 12 } } } } })
// @ts-expect-error variant uses raw value
styleVariants<Status>({ pending: {}, ready: { color: 'blue' } })
// @ts-expect-error VE would append px
style({ aspectRatio: 1.5 })
// @ts-expect-error every domain state needs a class
styleVariants<Status>({ ready: {} })
// @ts-expect-error background positions also belong to the background contract
style({ backgroundPosition: '10px 20px' })
// @ts-expect-error gradient in an image property
style({ maskImage: 'linear-gradient(red, blue)' })
// @ts-expect-error prefixed background color may not bypass tokens
style({ WebkitTextFillColor: '#fff' })
// @ts-expect-error a raw fallback is not a contract token
style({ padding: 'var(--missing, 999px)' })
// @ts-expect-error two references cannot hide a raw value between them
style({ margin: `${tokens.space.inset} 999px ${tokens.space.inset}` })
// @ts-expect-error an unregistered variable is not a contract token either
style({ color: 'var(--unknown)' })
