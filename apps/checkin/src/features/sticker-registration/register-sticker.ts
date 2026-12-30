export async function registerSticker(code: string, signal: AbortSignal) {
  const response = await fetch('/api/check-in', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
    signal,
  })
  switch (response.status) {
    case 201: return 'complete'
    case 401: return 'login'
    case 409: return 'duplicate'
    case 404: return 'invalid'
    default: return 'network'
  }
}
