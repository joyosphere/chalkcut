import { decodeSticker } from './decode-sticker'

export function startStickerCamera(
  video: HTMLVideoElement,
  onCode: (code: string) => void,
  onFailure: () => void,
) {
  let stopped = false
  let stream: MediaStream | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const stop = () => {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    for (const track of stream?.getTracks() ?? []) track.stop()
    if (stream && video.srcObject === stream) video.srcObject = null
  }
  const fail = () => {
    stop()
    onFailure()
  }
  const scan = () => {
    if (stopped) return
    if (!document.hidden && video.readyState >= 2) {
      let code: string | null
      try {
        code = decodeSticker(video, video.videoWidth, video.videoHeight)
      } catch {
        fail()
        return
      }
      if (code) {
        stop()
        onCode(code)
        return
      }
    }
    timer = setTimeout(scan, 200)
  }

  void (async () => {
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } }, audio: false,
      })
      if (stopped) {
        for (const track of media.getTracks()) track.stop()
        return
      }
      stream = media
      video.srcObject = media
      await video.play()
    } catch {
      if (!stopped) fail()
      return
    }
    scan()
  })()
  return stop
}
