import { style } from '../style'

export const frame = style({
  position: 'absolute', width: '100%', height: '100%', objectFit: 'cover', opacity: 0,
  transition: 'opacity 1.15s ease-in-out',
  selectors: { '&[data-current="true"]': { opacity: 1 } },
  '@media': { '(prefers-reduced-motion: reduce)': { transition: 'none' } },
})
