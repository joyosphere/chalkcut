import { style as emitStyle, styleVariants as emitVariants, type CSSProperties, type StyleRule } from '@vanilla-extract/css'

import type { tokens } from './tokens/contract.css'

type Token = typeof tokens.color.text
type Color = 'color' | `${string}Color` | 'fill' | 'stroke' | `background${string}` | `${string}Image`
type Space = `margin${string}` | `padding${string}` | `scrollMargin${string}` | `scrollPadding${string}`
  | 'gap' | `${string}Gap` | 'inset' | `inset${string}` | 'top' | 'bottom' | 'left' | 'right' | 'borderSpacing'
type Type = `font${string}` | 'lineHeight' | 'letterSpacing' | 'wordSpacing' | 'textIndent'
type Shorthand = 'outline' | 'textDecoration' | 'textShadow' | 'boxShadow' | 'columnRule' | 'textEmphasis'
  | 'border' | `border${'Top' | 'Bottom' | 'Left' | 'Right' | 'Block' | 'Inline' | 'BlockStart' | 'BlockEnd' | 'InlineStart' | 'InlineEnd'}`
  | 'borderImage' | 'borderImageSource' | 'listStyle' | 'listStyleImage'
type Keywords<K> =
  K extends 'backgroundRepeat' ? 'no-repeat' | 'repeat' :
  K extends 'backgroundSize' ? 'cover' | 'contain' | 'auto' :
  K extends 'backgroundPosition' ? 'center' :
  K extends `${string}Image` | 'outline' | 'textShadow' | 'boxShadow' ? 'none' :
  K extends 'background' | 'color' | `${string}Color` | 'fill' | 'stroke' ? 'transparent' | 'currentColor' | 'inherit' :
  K extends `margin${string}` | `inset${string}` | 'top' | 'bottom' | 'left' | 'right' ? 'auto' :
  K extends Type ? 'inherit' : never

// Preserve vanilla-extract's selector/query grammar; narrow the same leaves at every depth.
type Checked<T> = {
  [K in keyof T]: K extends 'aspectRatio' ? string :
    K extends Color | Space | Type | Shorthand | `${string}Radius` ? Token | Extract<Keywords<K>, T[K]> :
    K extends keyof CSSProperties ? T[K] :
    K extends 'vars' ? never : Checked<NonNullable<T[K]>>
}

export function style(rule: Checked<StyleRule>) {
  return emitStyle(rule)
}

export function styleVariants<K extends string>(rules: Record<K, Checked<StyleRule>>) {
  return emitVariants(rules)
}
