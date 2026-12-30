/** @jsxImportSource preact */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { decodeStickerPhoto } from './decode-sticker'
import { registerSticker } from './register-sticker'
import { RegistrationComplete } from './registration-complete'
import { startStickerCamera } from './sticker-camera'
import * as c from './sticker.css'

type Failure = 'camera' | 'photo' | 'duplicate' | 'invalid' | 'network'
const failures: Record<Failure, [string, string, string]> = {
  camera: ['Camera access is off', 'Allow camera access in your browser settings, then return here.', 'Try camera again'],
  photo: ['No sticker found', 'Choose a clear photo of the sticker QR code, or try the camera again.', 'Try camera again'],
  duplicate: ['Sticker already in use', 'This sticker belongs to another account. Use a different sticker.', 'Scan another sticker'],
  invalid: ['Sticker not recognized', 'Use a printed ChalkCut sticker from this gym.', 'Scan another sticker'],
  network: ['Could not register sticker', 'Check your connection and scan again. Your check-in has not been confirmed.', 'Try again'],
}

export function StickerScan({ loginPath }: { loginPath: string }) {
  const video = useRef<HTMLVideoElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const choosing = useRef(false)
  const camera = useRef<(() => void) | null>(null)
  const request = useRef<AbortController | null>(null)
  const active = useRef(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [complete, setComplete] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [attempt, setAttempt] = useState(0)

  const fail = (reason: Failure) => {
    request.current = null
    setSubmitting(false)
    setFailure(reason)
  }

  // One attempt owns both decoding and registration, regardless of the input.
  const submit = async (readCode: () => string | null | Promise<string | null>) => {
    if (!active.current || request.current) return
    const controller = new AbortController()
    const { signal } = controller
    request.current = controller
    camera.current?.()
    setFailure(null)

    let code: string | null
    try {
      code = await readCode()
    } catch {
      if (!signal.aborted) fail('photo')
      return
    }
    if (signal.aborted) return
    if (!code) { fail('photo'); return }

    setSubmitting(true)
    try {
      const result = await registerSticker(code, signal)
      if (signal.aborted) return
      if (result === 'complete') {
        setComplete(true)
        setSubmitting(false)
      } else if (result === 'login') {
        location.assign(loginPath)
      } else {
        fail(result)
      }
    } catch {
      if (!signal.aborted) fail('network')
    }
  }

  useEffect(() => {
    active.current = true
    const suspend = () => {
      active.current = false
      camera.current?.()
      if (request.current) {
        request.current.abort()
        request.current = null
      }
    }
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      active.current = true
      setSubmitting(false)
      setAttempt(value => value + 1)
    }
    window.addEventListener('pagehide', suspend)
    window.addEventListener('pageshow', restore)
    return () => {
      suspend()
      window.removeEventListener('pagehide', suspend)
      window.removeEventListener('pageshow', restore)
    }
  }, [])
  useEffect(() => {
    if (choosing.current) return
    if (complete || failure || request.current || !active.current || !video.current) return
    const stop = startStickerCamera(video.current, code => { void submit(() => code) }, () => fail('camera'))
    camera.current = stop
    return () => { stop(); camera.current = null }
  }, [attempt, complete])
  const retry = () => { setFailure(null); setAttempt(value => value + 1) }
  const choose = () => { choosing.current = true; camera.current?.(); input.current?.click() }
  const choosePhoto = (field: HTMLInputElement) => {
    choosing.current = false
    const file = field.files?.[0]
    field.value = ''
    if (file) void submit(() => decodeStickerPhoto(file))
    else if (!failure) retry()
  }
  if (complete) return <RegistrationComplete />
  return <main class={c.mobile} aria-label="Register your sticker" aria-busy={submitting}>
    <img class={c.logo} src="/checkin/chalkcut-wordmark.svg" alt="ChalkCut" />
    <header class={c.heading}><span class={c.venue}>THE CLIMB SEONGSU</span><h1 class={c.title}>Scan your<br />sticker.</h1></header>
    <div class={c.window}><video ref={video} class={c.video} muted playsInline aria-label="Sticker camera preview" /><span class={c.corners} /></div>
    <footer class={c.footer}><p class={c.note} role="status">{submitting ? 'Registering your sticker…' : 'Fit the sticker inside the frame.'}</p><button class={c.button} type="button" disabled={submitting} onClick={choose}>Choose a photo</button></footer>
    <input ref={input} type="file" accept="image/*" hidden onCancel={event => choosePhoto(event.currentTarget)} onChange={event => choosePhoto(event.currentTarget)} />
    {failure && <ScanNotice failure={failure} retry={retry} choose={choose} />}
  </main>
}

function ScanNotice({ failure, retry, choose }: { failure: Failure; retry: () => void; choose: () => void }) {
  const [title, description, action] = failures[failure]
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const panel = dialog.current
    if (!panel) return
    const target = panel.scrollHeight > panel.clientHeight ? panel.querySelector('h2') : panel.querySelector('button')
    if (target) target.autofocus = true
    panel.showModal()
    target?.focus({ preventScroll: true })
    panel.scrollTop = 0
  }, [failure])
  return <dialog ref={dialog} class={c.dialog} aria-labelledby="scan-error" aria-describedby="scan-description"
    onCancel={event => event.preventDefault()}>
    <span class={c.context}>STICKER SCAN</span>
    <h2 id="scan-error" class={c.dialogTitle} tabIndex={-1}>
      <span class={c.literal}>{title}</span>
      <span class={c.marker} aria-hidden="true">
        {title.split(' ').map(word => <span key={word}> <span class={c.word}>
          {Array.from(word, (letter, i) => <span class={c.letter} key={word + i}>{letter}</span>)}
        </span></span>)}
      </span>
    </h2>
    <p class={c.copy} id="scan-description">{description}</p>
    <div class={c.actions}>
      <button class={c.primary} type="button" onClick={retry}>{action}</button>
      <button class={c.secondary} type="button" onClick={choose}>Choose a photo</button>
    </div>
  </dialog>
}
