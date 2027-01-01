import { createTheme, fontFace, keyframes } from '@vanilla-extract/css'
import { type Semantic, tokens } from './contract.css'
import { metrics, palette } from './palette'

export const checkin = createTheme(tokens, {
  ...metrics, font: { body: '"Space Grotesk", sans-serif' },
  color: { text: palette.chalk, surface: palette.charcoal, accent: palette.lime },
})

const bodoni = fontFace({ src: 'url(/checkin/fonts/bodoni-moda.ttf)', fontWeight: '100 900', fontDisplay: 'swap' })
const sans = fontFace({ src: 'url(/checkin/fonts/spacegrotesk.ttf)', fontDisplay: 'swap' })
const mono = fontFace({ src: 'url(/checkin/fonts/martianmono.ttf)', fontDisplay: 'swap' })
const syne = fontFace({ src: 'url(/checkin/fonts/syne.ttf)', fontWeight: '400 800', fontDisplay: 'swap' })
const attach = keyframes({ from: { transform: 'translateY(-4px) scaleX(1.025)' }, to: { transform: 'none' } })
const column = 'min(100vw, max(320px, calc(100svh * 390 / 844)))'
const gutter = `clamp(22px, calc(${column} * .07), 36px)`
const overhang = `min(24px, calc(${gutter} - 2px))`
const [entryTheme, entryContract] = createTheme({
  canvas: '#090a08', photo: '#161713', frame: '#171815', chrome: '#0b0c0a', button: '#fff', line: '#898b7c',
  vignette: 'linear-gradient(20deg,#050605aa,transparent 60%)', backdrop: '#07080555', shadow: '0 1px 14px #0004',
  zero: '0', outer: '5.4vmin 5.4vmin 3.8vmin', copySpace: '2.7vmin 0 .8vmin', baseline: '1.7vmin', tabletCopyY: '23%',
  tabletOrbitX: 'calc(-5.4vmin - 10vw)', landscapeOrbitX: '1vw',
  qrX: '44%', qrY: '40%', rail: '7%', cap: '4%', headingY: '8.4%', labelGap: '1.35cqw',
  photoInset: '26% 0 20.5%', footer: '6%', circle: '50%', orb: '64% 36% 46% 54% / 65% 49% 51% 35%',
  dialogInset: '22px', dialogPadding: '20px 22px', retryPadding: '10px 16px', retryGap: '18px',
  tabletMono: `clamp(8px,1.65vmin,25px)/1.2 ${mono},monospace`, eyebrow: `max(11px,2.4cqw)/1.2 ${mono},monospace`,
  hero: `550 min(16.7vw,12.8dvh)/.95 ${bodoni},Georgia`, mobileTitle: `530 16.8cqw/.92 ${bodoni},Georgia`,
  instruction: `600 min(5.3vw,4.5dvh)/1.02 ${sans},sans-serif`, caption: `4.2cqw/1.15 ${sans},sans-serif`,
  dialog: `16px/1.42 ${sans},sans-serif`, dialogTitle: `600 25px/1.08 ${sans},sans-serif`,
  tap: {
    offset: '17%', phoneLeft: '-23%', phoneTop: '18%',
    left: '19%', bottom: '12%', inset: '1% 6%', size: 'clamp(1rem,6vw,2rem)',
  },
  stationLogin: {
    inset: '0 max(6vw, (100vw - 480px) / 2) 6svh', compactBottom: '4svh', gap: '2svh',
    status: `600 .875rem ${mono},monospace`, title: `700 min(18vw,5rem)/.95 ${sans},sans-serif`, tracking: '-.04em',
    titleMargin: '2.5svh 0 0', compactTitle: 'min(16vw,9svh)', compactCopy: '1rem',
    actionGap: '4svh', compactActionGap: '3svh',
  },
  print: {
    wall: '#0a0b09', gap: 'clamp(16px,3svh,32px)', headerGap: '10px',
    inset: 'max(22px,env(safe-area-inset-top)) max(min(5.8vw,32px),env(safe-area-inset-right)) max(26px,env(safe-area-inset-bottom)) max(min(5.8vw,32px),env(safe-area-inset-left))',
    body: `500 1.0625rem/1.4 ${sans},sans-serif`, header: `700 .875rem/1.4 ${sans},sans-serif`,
    title: `550 clamp(2.5rem,16cqw,5rem)/1 ${bodoni},serif`, tracking: '-.028em',
    muted: '#c7cabb', copyGap: '-8px', button: `700 1.25rem/1.4 ${sans},sans-serif`, buttonInset: '16px 10px',
    mark: `700 min(11vw,7svh,56px)/1.18 ${bodoni},serif`, top: '3%', right: '-5%', logoGap: 'clamp(30px,8svh,80px)',
    printer: 'url(/checkin/nfc-chalk.webp) left center/200% auto no-repeat',
  },
  home: {
    wall: '#0a0b09', safe: 'env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)',
    body: `500 1.125rem/1.4 ${sans},sans-serif`, title: `550 max(2rem,16cqw)/.98 ${bodoni},serif`, tracking: '-.028em',
    inset: '0 5.8%', titleMargin: '9% 5.8% 6%', alert: '5%', googleMargin: '9% 5.8%', padding: '16px 10px', gap: '10px',
    crop: '56% 44% 23% 77% / 65% 27% 73% 35%', photo: 'url(/checkin/frames/rear/action-3.webp) center 42%/cover',
    visit: '6% 5.8% 0', gymMargin: '2% 5.8% 5%', last: `500 .8rem ${mono},monospace`, gym: `700 1.15rem ${syne},sans-serif`,
    gridGap: '2px', badge: '4px 6px', status: `600 .85rem ${mono},monospace`,
    clipsMargin: '4% 5.8% 9%', clips: `700 1.25rem/1.4 ${sans},sans-serif`,
    google: `700 1.125rem/1.4 ${sans},sans-serif`,
  },
  notice: {
    column, inset: `26px ${gutter} max(26px,env(safe-area-inset-bottom))`, scroll: '8px',
    wall: 'linear-gradient(90deg,#121310a6,transparent), radial-gradient(circle,#030403 1.5px,#31332c 2px 3px,transparent 3.4px) 10px 12px / 46px 46px #121310',
    edge: '0 -1px 0 #2a2c25', veil: '#07080570', copy: '#d9dcd1',
    context: `.6875rem/1.3 ${mono},monospace`, body: `1rem/1.42 ${sans},sans-serif`,
    warning: 'linear-gradient(currentColor 63%,transparent 63% 77%,currentColor 77%)', warningGap: '.65em',
    paper: 'repeating-linear-gradient(transparent 0 3px,#4a3d1f0f 3px 4px) #e4dfc9', ink: '#141416', error: '#982617',
    tear: 'polygon(3px 0,99% 0,100% 14%,99% 29%,100% 38%,98.8% 51%,100% 60%,99% 74%,100% 86%,99% 100%,4px 100%,1px 87%,5px 73%,0 57%,3px 42%,1px 30%,6px 16%)',
    motion: `${attach} 380ms cubic-bezier(.2,.8,.2,1)`,
    heading: `700 1.5625rem/1.16 ${syne},sans-serif`, tracking: '-.01em',
    titleMargin: `12px 0 0 calc(-1 * ${overhang})`, titleInset: `11px 24px 12px ${overhang}`, largeInset: '18px',
    copyGap: '18px', actionMargin: '20px', actionGap: '8px 14px',
    primary: `700 1rem/1.28 ${sans},sans-serif`, secondary: `600 1rem/1.28 ${sans},sans-serif`,
    primaryInset: '12px 24px 13px', secondaryInset: '12px 4px 13px',
  },
  scanHead: '12%', scanWindow: '37% 5% 23%', scanRadius: '60% 40% 52% 48% / 46% 48% 52% 54%',
  scanCorners: 'linear-gradient(#fff,#fff) left top / 13% 3px,linear-gradient(#fff,#fff) left top / 3px 13%,linear-gradient(#fff,#fff) right top / 13% 3px,linear-gradient(#fff,#fff) right top / 3px 13%,linear-gradient(#fff,#fff) left bottom / 13% 3px,linear-gradient(#fff,#fff) left bottom / 3px 13%,linear-gradient(#fff,#fff) right bottom / 13% 3px,linear-gradient(#fff,#fff) right bottom / 3px 13%',
  scanFoot: '3%', scanNote: `4.7cqw/1.2 ${sans},sans-serif`, scanHeading: `500 16cqw/.96 ${bodoni},Georgia`,
  successCap: '5%', successInset: '14% 0 28%', successRadius: '55% 45% 52% 48% / 43% 56% 44% 57%', successStatus: '75.5%', successTitle: '79%',
  successLabel: `3.2cqw/1.2 ${sans},sans-serif`, successHeading: `500 7.6cqw/1.06 ${sans},sans-serif`,
  successSerif: `500 11.8cqw/1.07 ${bodoni},Georgia`, successLink: `500 3.6cqw/1.2 ${sans},sans-serif`,
  crop51: '51% center', crop50: '50% center', crop48: '48% center', crop42: '42% center', crop46: '46% center', crop60: '60% center', crop45: '45% center', crop61: '61% center',
  successGap: '1.8cqw', linkBottom: '1%',
  tight: '-.052em', tracked: '.09em', retryText: `600 16px ${sans},sans-serif`,
})
export { entryTheme }
export const entry = entryContract as Semantic<typeof entryContract>
