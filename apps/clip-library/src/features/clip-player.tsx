/** @jsxImportSource preact */
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { type Clip, type ClipFeed, type Playback, clock, dateLabel } from './clip-feed'
import { Recovery } from './recovery'
import * as css from './player.css'

interface PlayerProps {
  clip: Clip
  feed: ClipFeed
  close: () => void
  denied: (id: string) => void
  interrupted: (source: 'request' | 'media') => void
  previous?: () => void
  next?: () => void
}

export function ClipPlayer({ clip, feed, close, denied, interrupted, previous, next }: PlayerProps) {
  const dialog = useRef<HTMLDialogElement>(null), media = useRef<HTMLVideoElement>(null)
  const [grant, setGrant] = useState<Playback>()
  const resume = useRef(0)
  const [request, refresh] = useState(0)
  const [playing, playState] = useState(false), [elapsed, position] = useState(0)
  const [mediaDuration, setMediaDuration] = useState<number>()
  const duration = mediaDuration ?? clip.duration
  useLayoutEffect(() => {
    const modal = dialog.current
    modal?.showModal()
    return () => modal?.close()
  }, [])
  useLayoutEffect(() => {
    let active = true
    feed.playback(clip.id).then(result => {
      if (!active) return
      if (result.status === 'denied') denied(clip.id)
      else if (result.status === 'ready' && !(result.validUntil > Date.now())) setGrant({ status: 'expired' })
      else setGrant(result)
    }, () => { if (active) interrupted('request') })
    return () => { active = false }
  }, [clip.id, feed, request, denied, interrupted])
  useLayoutEffect(() => {
    if (grant?.status !== 'ready') return
    function expire() {
      resume.current = media.current?.currentTime ?? resume.current
      media.current?.pause()
      setGrant({ status: 'expired' })
    }
    const timer = window.setTimeout(expire, Math.max(0, grant.validUntil - Date.now()))
    const video = media.current
    return () => {
      window.clearTimeout(timer)
      video?.pause()
      video?.removeAttribute('src')
      video?.load()
    }
  }, [grant])
  function fitFilm() {
    const v = media.current, modal = dialog.current
    if (!v?.videoWidth || !modal) return
    const scale = Math.min(modal.clientWidth / v.videoWidth, modal.clientHeight / v.videoHeight)
    v.width = Math.round(v.videoWidth * scale); v.height = Math.round(v.videoHeight * scale)
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(fitFilm)
    if (dialog.current) observer.observe(dialog.current)
    return () => observer.disconnect()
  }, [])
  return <dialog ref={dialog} class={css.dialog} aria-label="Clip player"
    onCancel={e => { e.preventDefault(); close() }} onPointerUp={e => { if (e.target === e.currentTarget) close() }}>
    <div class={css.film}>
      {grant?.status === 'ready' && <video ref={media} class={css.video} src={grant.url} muted playsInline autoPlay
        onDurationChange={e => {
          const seconds = e.currentTarget.duration
          setMediaDuration(Number.isFinite(seconds) && seconds > 0 ? seconds : undefined)
        }}
        aria-label="Climbing clip" onLoadedMetadata={e => { fitFilm(); e.currentTarget.currentTime = resume.current }}
        onSeeking={e => position(e.currentTarget.currentTime)} onTimeUpdate={e => position(e.currentTarget.currentTime)}
        onError={() => interrupted('media')} onPlay={() => playState(true)} onPause={() => playState(false)} />}
      <header class={css.head}><div class={css.details}><time class={css.stamp}>{dateLabel(clip.date)}</time><strong>{clip.gym}</strong><small>{clip.time}</small></div>
        <button type="button" class={css.close} aria-label="Close clip player" onClick={close}>×</button></header>
      {duration != null && <input class={css.seek} type="range" aria-label="Seek through clip" min={0} max={duration} step=".1" value={elapsed}
        onInput={e => { if (media.current?.readyState) media.current.currentTime = Number(e.currentTarget.value) }} />}
      <footer class={css.foot}><button type="button" class={css.transport} aria-label={playing ? 'Pause clip' : 'Play clip'}
        onClick={() => { const v = media.current; if (v?.paused) void v.play().catch(() => {}); else v?.pause() }}>{playing ? 'Pause' : 'Play'}</button>
        <output>{clock(elapsed)}{duration != null && ` / ${clock(duration)}`}</output>
        <div class={css.neighbors}><button type="button" class={css.close} aria-label="Previous clip" disabled={!previous} onClick={previous}>←</button>
          <button type="button" class={css.close} aria-label="Next clip" disabled={!next} onClick={next}>→</button></div></footer>
    </div>
    {grant?.status === 'expired' && <Recovery issue="expired" recover={() => { setGrant(undefined); refresh(n => n + 1) }} />}
  </dialog>
}
