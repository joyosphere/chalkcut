/** @jsxImportSource preact */
import { observePhotoFade } from '@chalkcut/ui/photo-fade'
import { frame } from '@chalkcut/ui/photo-fade.css'
import { useEffect, useRef } from 'preact/hooks'

export const loginPhotos = ['rear/action-3', 'gestures/shot-2', 'rear/action-0', 'gestures/shot-3',
  'rear/action-1', 'gestures/shot-4', 'rear/action-2']

export function Photos({ className, photos, panZoomClass }: { className: string; photos: string[]; panZoomClass?: string }) {
  const root = useRef<HTMLDivElement>(null)
  const panZoom = Boolean(panZoomClass)
  useEffect(() => root.current ? observePhotoFade(root.current, { panZoom }) : undefined, [panZoom])
  return <div ref={root} class={className} aria-hidden="true">{photos.map((photo, i) =>
    <img key={photo} class={panZoomClass ? `${frame} ${panZoomClass}` : frame} src={`/checkin/frames/${photo}.webp`}
      alt="" data-current={i === 0 ? 'true' : undefined} />)}</div>
}
