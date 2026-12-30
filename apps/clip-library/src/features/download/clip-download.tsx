/** @jsxImportSource preact */
import type { RefObject } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { Clip, ClipFeed } from '../clip-feed'
import * as css from '../library.css'
import { Recovery } from '../recovery'
import { useDownloadQueue } from './download-queue'

type Selection = { feed?: ClipFeed; selected: Clip[]; fallback: RefObject<HTMLElement | null> }

// Keep prepared files across selections, but bind prompts and share callbacks to one batch.
export function ClipDownload({ feed, selected, fallback }: Selection) {
  const queue = useDownloadQueue(feed, selected)
  const batch = JSON.stringify(selected.map(clip => clip.id))
  return <ShareButton key={batch} fallback={fallback} feed={feed} selected={selected} {...queue} />
}

function ShareButton({ feed, selected, fallback, results, retry }: Selection & ReturnType<typeof useDownloadQueue>) {
  const [state, setState] = useState<'waiting' | 'sharing' | 'canceled' | 'failed'>()
  const button = useRef<HTMLButtonElement>(null)
  const pending = results.some(result => !result)
  const failed = results.includes('failed')
  useEffect(() => { if (state === 'waiting' && failed) setState('failed') }, [state, failed])
  function activate() {
    if (failed) return setState('failed')
    if (pending) return setState('waiting')
    const ready = results.filter(result => result !== undefined && result !== 'failed')
    const files = ready.map(({ blob }, i) => new File([blob], `chalkcut-${selected[i].date}-${i + 1}.mp4`, { type: blob.type }))
    if (ready.some(item => item.expired()) || typeof navigator.share !== 'function' || !navigator.canShare?.({ files })) return setState('failed')
    setState('sharing')
    navigator.share({ files }).then(() => setState(undefined),
      error => setState(error instanceof DOMException && error.name === 'AbortError' ? 'canceled' : 'failed'))
  }
  function recover() {
    setState(undefined); retry()
  }
  return <>
    <button ref={button} class={css.download} type="button" aria-busy={!!feed?.download && selected.length > 0 && pending}
      disabled={state === 'sharing' || (state === 'waiting' && pending) || !selected.length || !feed?.download} onClick={activate}>
      {state === 'waiting' && selected.length ? pending ? 'Preparing videos…' : 'Open share menu' : 'Download'} <span class={css.downloadHold} aria-hidden="true">↓</span>
    </button>
    {(state === 'canceled' || state === 'failed') && <Recovery issue={state} recover={recover} returnFocus={button} fallback={fallback} />}
  </>
}
