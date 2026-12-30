import { createThemeContract } from '@vanilla-extract/css'

const contract = createThemeContract({
  color: { text: null, surface: null, accent: null },
  space: { inset: null }, radius: { panel: null }, font: { body: null },
})

// Only generated contracts issue token references. Do not brand strings at call sites.
declare const semantic: unique symbol
type Reference = `var(--${string})` & { readonly [semantic]: true }
export type Semantic<T> = { readonly [K in keyof T]: T[K] extends string ? Reference : Semantic<T[K]> }

export const tokens = contract as Semantic<typeof contract>
