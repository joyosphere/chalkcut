export function observePhotoFade(root: HTMLElement, { panZoom = false } = {}) {
  const frames = Array.from(root.querySelectorAll('img'))
  const decoded = new Set<HTMLImageElement>()
  for (const frame of frames) frame.decode().then(() => decoded.add(frame), () => {})
  const query = '(prefers-reduced-motion: reduce)'
  const motion = matchMedia(query)
  const paused = () => document.hidden || matchMedia(query).matches
  let active = Math.max(0, frames.findIndex(frame => frame.dataset.current === 'true'))
  let timer: number | undefined

  const movements = new Map<HTMLImageElement, Animation>()
  function move() {
    if (!panZoom) return
    const frame = frames[active]
    movements.get(frame)?.cancel()
    // Keep drifting through the outgoing fade, alternating push-in and pull-back.
    const side = active % 3 === 0 ? -1 : 1
    const path = [
      { transform: 'translate(0%, 0%) scale(1)' },
      { transform: `translate(${side * 1.6}%, 1.5%) scale(1.09)` },
    ]
    movements.set(frame, frame.animate(active % 2 ? path.reverse() : path,
      { duration: 6200, easing: 'cubic-bezier(.25,.1,.55,1)', fill: 'forwards' }))
  }

  function stop() {
    window.clearInterval(timer)
    for (const animation of movements.values()) animation.cancel()
    movements.clear()
  }

  function show(index: number) {
    delete frames[active].dataset.current
    active = index
    frames[active].dataset.current = 'true'
  }

  function schedule() {
    stop()
    if (panZoom && motion.matches && active !== 0) {
      show(0)
    }
    if (paused() || frames.length < 2) return
    move()
    timer = window.setInterval(() => {
      if (paused()) return
      const next = (active + 1) % frames.length
      if (!decoded.has(frames[next])) return
      show(next)
      move()
    }, 5000)
  }

  schedule()
  document.addEventListener('visibilitychange', schedule)
  motion.addEventListener('change', schedule)
  return () => {
    stop()
    document.removeEventListener('visibilitychange', schedule)
    motion.removeEventListener('change', schedule)
  }
}
