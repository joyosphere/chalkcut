export function observePhotoFade(root: HTMLElement) {
  const frames = Array.from(root.querySelectorAll('img'))
  const decoded = new Set<HTMLImageElement>()
  for (const frame of frames) frame.decode().then(() => decoded.add(frame), () => {})
  const query = '(prefers-reduced-motion: reduce)'
  const motion = matchMedia(query)
  const paused = () => document.hidden || matchMedia(query).matches
  let active = Math.max(0, frames.findIndex(frame => frame.dataset.current === 'true'))
  let timer: number | undefined

  function schedule() {
    window.clearInterval(timer)
    if (paused() || frames.length < 2) return
    timer = window.setInterval(() => {
      if (paused()) return
      const next = (active + 1) % frames.length
      if (!decoded.has(frames[next])) return
      delete frames[active].dataset.current
      frames[next].dataset.current = 'true'
      active = next
    }, 5000)
  }

  schedule()
  document.addEventListener('visibilitychange', schedule)
  motion.addEventListener('change', schedule)
  return () => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', schedule)
    motion.removeEventListener('change', schedule)
  }
}
