/** @jsxImportSource preact */
import type { RefObject } from 'preact'
import { useId, useLayoutEffect, useRef } from 'preact/hooks'
import { letter, word } from './library/empty-library.css'
import * as css from './library.css'

const messages = {
  denied: ['CLIP PLAYER', 'Clip no longer available', 'You no longer have access to this clip.', 'Back to library'],
  expired: ['CLIP PLAYER', 'Playback link expired', 'Refresh the link to keep watching this clip.', 'Refresh link'],
  paused: ['YOUR CLIPS', 'Sync paused', 'Check your connection and try again.', 'Retry sync'],
  canceled: ['DOWNLOAD', 'Download canceled', 'Your selection is unchanged.', 'Back to selection'],
  failed: ['DOWNLOAD', 'Couldn’t save clips', 'Check your connection. Your clips are still selected.', 'Back to selection'],
}
export function Recovery({ issue, recover, returnFocus, fallback }: {
  issue: keyof typeof messages; recover: () => void; returnFocus?: RefObject<HTMLButtonElement | null>
  fallback?: RefObject<HTMLElement | null>
}) {
  const id = useId(), description = `${id}-body`
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const target = dialog.scrollHeight > dialog.clientHeight ? dialog.querySelector('h2') : dialog.querySelector('button')
    if (target) target.autofocus = true
    dialog.showModal()
    target?.focus({ preventScroll: true })
    dialog.scrollTop = 0
    return () => {
      dialog.close()
      // The same snapshot can remove the dialog and its Download button.
      queueMicrotask(() => {
        if (returnFocus?.current?.isConnected) returnFocus.current.focus({ preventScroll: true })
        else if (document.activeElement === document.body) fallback?.current?.focus({ preventScroll: true })
      })
    }
  }, [returnFocus, fallback])
  const [context, title, body, action] = messages[issue]
  const download = issue === 'canceled' || issue === 'failed'
  return <dialog ref={ref} class={css.recovery} data-error={issue === 'denied' || issue === 'failed' || undefined}
    data-download={download || undefined} aria-labelledby={id} aria-describedby={description} onCancel={e => { e.preventDefault(); recover() }}>
    <small class={css.recoveryContext}>{context}</small>
    <h2 id={id} class={css.recoveryTitle} tabIndex={-1} aria-label={title}>
      <span class={css.marker} aria-hidden="true">
        {title.split(' ').map((part, i) => <>{i > 0 && ' '}
          <span class={word}>{[...part].map(char => <span class={letter}>{char}</span>)}</span>
        </>)}
      </span>
    </h2>
    <p id={description} class={css.recoveryBody}>{body}</p>
    <button type="button" class={css.recoverAction} onClick={recover}>{action}</button>
  </dialog>
}
