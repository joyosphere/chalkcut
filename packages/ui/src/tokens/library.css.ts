import { createTheme, fontFace, keyframes } from '@vanilla-extract/css'
import { type Semantic, tokens } from './contract.css'
import { metrics, palette } from './palette'

export const library = createTheme(tokens, {
  ...metrics, font: { body: '"Syne", sans-serif' },
  color: { text: palette.film, surface: palette.ink, accent: palette.lime },
})

const bodoni = fontFace({ src: 'url(/checkin/fonts/bodoni-moda.ttf)', fontWeight: '100 900', fontDisplay: 'swap' })
const syne = fontFace({ src: 'url(/checkin/fonts/syne.ttf)', fontWeight: '400 800', fontDisplay: 'swap' })
const mono = fontFace({ src: 'url(/checkin/fonts/martianmono.ttf)', fontDisplay: 'swap' })
const stick = keyframes({ from: { transform: 'translateY(-4px) scaleX(1.025)' }, to: { transform: 'none' } })
const gutter = 'clamp(22px,7vw,36px)', overhang = `min(24px,calc(${gutter} - 2px))`
const [clipsTheme, contract] = createTheme({
  canvas: '#0a0b09', backdrop: '#22231f', zero: '0', rail: '0 5.8cqw', headingInset: 'clamp(27px,8cqw,38px) 5.8cqw clamp(24px,7cqw,34px)',
  empty: {
    title: `550 clamp(2.2rem,10.8cqw,3.2rem)/1 ${bodoni},serif`,
    wallInset: 'clamp(30px,9.4svh,140px) 0 32px',
    bolts: 'radial-gradient(circle,#030403 0 1.5px,#31332c 1.9px 3px,transparent 3.4px) 10px 12px / 46px 46px',
    fade: 'linear-gradient(transparent,#000 22%)',
    startOffset: '50%', holdInset: '-4%', silhouette: 'url(/checkin/hold-drift.svg)',
    hold: 'radial-gradient(circle at 68% 45%,#020301 0 3px,#171811 3.5px 5px,transparent 5.5px), radial-gradient(ellipse at 61% 39%,#62635d,#252620 44%,#171815 76%)',
    stripLeft: '-15%', stripTop: '90%',
    paper: 'repeating-linear-gradient(0deg,transparent 0 3px,#4a3d1f0f 3px 4px),#e4dfc9',
    tear: 'polygon(1px 0,calc(100% - 5px) 0,100% 9%,calc(100% - 2px) 16%,calc(100% - 3px) 29%,calc(100% - 1px) 35%,calc(100% - 4px) 41%,calc(100% - 2px) 55%,calc(100% - 5px) 61%,100% 73%,calc(100% - 3px) 80%,100% 91%,calc(100% - 4px) 100%,4px 100%,6px 85%,1px 72%,3px 62%,0 50%,3px 34%,2px 23%,6px 16%)',
    stick: `${stick} 380ms cubic-bezier(.2,.8,.2,1)`,
    label: `700 1.6875rem/1.16 ${syne},sans-serif`, tracking: '-.01em', ink: '#141416',
    labelOffset: 'clamp(56px,18cqw,88px) 0 0 -12px', paperInset: '0 2px 0 0',
    labelInset: '13px 26px 14px 34px', compactInset: '18px',
    hint: `.9375rem/1.4 ${syne},sans-serif`, hintInk: '#c7cabb',
    hintOffset: 'clamp(24px,5svh,50px) 14% 0 5.8%', compactEnd: '5.8%',
    shade: '#0a0b09bf', shadeShadow: '0 0 14px 7px #0a0b09bf',
  },
  tight: '-.028em', title: `550 clamp(35px,10.8cqw,51px)/.98 ${bodoni},serif`,
  sheetInset: `26px ${gutter} max(26px,env(safe-area-inset-bottom))`, scrollPadding: '8px', veil: '#07080570',
  sheet: 'linear-gradient(90deg,#121310a6,transparent), radial-gradient(circle,#030403 1.5px,#31332c 2px 3px,transparent 3.4px) 10px 12px / 46px 46px #121310',
  edge: '0 -1px 0 #2a2c25', warning: 'linear-gradient(currentColor 63%,transparent 63% 77%,currentColor 77%)', warningGap: '.65em',
  downloadRecoveryInset: 'min(32vh,230px)',
  downloadRecoveryBorder: '#64675c', downloadRecoveryShadow: '0 8px 24px #0005',
  recoveryContext: `.6875rem/1.3 ${mono},monospace`, recoveryTracking: '.09em', error: '#982617',
  recoveryTitle: `700 1.5625rem/1.16 ${syne},sans-serif`, titleMargin: `12px 0 0 calc(-1 * ${overhang})`, titleInset: `11px 24px 12px ${overhang}`,
  recoveryBody: `1rem/1.42 ${syne},sans-serif`, recoveryBodyInk: '#d9dcd1', copyMargin: '18px 0 0',
  recoveryButtonGap: '20px', buttonInset: '12px 24px 13px', recoveryButtonText: `700 1rem/1.28 ${syne},sans-serif`,
  black: '#000', solid: '1', barInset: '6px max(14px,env(safe-area-inset-right))', hold: '57% 43% 47% 53% / 51% 59% 41% 49%',
  headShade: 'linear-gradient(to bottom,#070807b0,transparent)', footShade: 'linear-gradient(to top,#070807c0,transparent)',
  seekTop: '23.5%', seekRight: '5px', tickShift: '-2px', ticks: 'repeating-linear-gradient(to top,#ffffffad 0 2px,transparent 2px 6px)',
  dockTop: '64px', round: '50%', tileGap: '2px', chipInset: '4px 7px', chipOffset: '8px', chipRadius: '4px', glass: 'rgba(12,13,11,.75)',
  chip: `500 clamp(11px,3.15cqw,15px)/1.2 ${mono},monospace`, label: `600 14px/1.2 ${syne},sans-serif`,
  downloadLabel: `550 clamp(28px,8.5cqw,38px)/1 ${bodoni},serif`,
  loading: `700 28px/1 ${syne},sans-serif`, body: `16px/1.4 ${syne},sans-serif`,
})
export { clipsTheme }
export const clips = contract as Semantic<typeof contract>
