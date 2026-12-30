/** @jsxImportSource preact */
import { useEffect, useRef } from 'preact/hooks'
import { observePhotoFade } from '@chalkcut/ui/photo-fade'
import { frame } from '@chalkcut/ui/photo-fade.css'
import * as c from './sticker.css'

const successFrames = ['f02', 'f05', 'f05', 'f02', 'f05', 'f02', 'f05', 'f05', 'f05', 'f02']

export function RegistrationComplete() {
  const photos = useRef<HTMLDivElement>(null)
  useEffect(() => { if (photos.current) return observePhotoFade(photos.current) }, [])
  return <main class={c.mobile} aria-label="Check-in complete">
    <img class={c.successLogo} src="/checkin/chalkcut-wordmark.svg" alt="ChalkCut" />
    <div ref={photos} class={c.successPhoto} role="img" aria-label="A climber with a ChalkCut sticker attached to the back of their shirt">
      {successFrames.map((set, index) => <img key={`${set}-${index}`} class={`${frame} ${c.successFrame} ${c.crop[String(index) as keyof typeof c.crop]}`} data-current={index === 2} src={`/checkin/frames/${set}/look-${index}.webp`} alt="" />)}
    </div>
    <div class={c.status} role="status"><svg class={c.tick} viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="10" class={c.tickCircle} /><path d="m5 10 3 3 7-7" fill="none" class={c.tickLine} stroke-width="2" /></svg>Sticker registered</div>
    <h1 class={c.successTitle}>Stick it on your back.<span class={c.serif}>Get your clip.</span></h1>
    <a class={c.library} href="/clips">View clips</a>
  </main>
}
