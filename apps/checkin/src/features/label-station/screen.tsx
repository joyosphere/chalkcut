/** @jsxImportSource preact */
import { checkin, entryTheme } from '@chalkcut/ui/themes/checkin'
import { render } from 'preact'
import { useState } from 'preact/hooks'
import * as tape from '../sticker-registration/sticker.css'
import * as c from './screen.css'

type Intent = { action: 'print' | 'retry' | 'confirm'; nonce: string }
const messages: Record<string, [string, string]> = {
  print: ['Choose your gym', 'Select the gym where you’re printing this label.'],
  retry: ['Resume request', 'Select the gym to resume the previous request, not issue a new label.'],
  confirm: ['Check the printer', 'Inspect the printer and queue. Confirming this check will not print a label.'],
  queued: ['Label queued', 'Printing is not confirmed. Check the printer and queue before continuing.'],
  saving: ['Saving check…', 'No label will be requested.'],
  busy: ['Requesting label…', 'Wait for the station to respond.'],
  not_ready: ['Check printer setup', 'Verify the printer model, stock, queue and credentials, then restart the station.'],
  unauthorized: ['Device not authorized', 'Ask the operator to check the device credentials before continuing.'],
  exhausted: ['No labels left today', 'Try again tomorrow at The Climb Seongsu.'],
  unavailable: ['Connection lost', 'Reconnect, then review the same request.'],
  uncertain: ['Delivery uncertain', 'Check the printer and queue before requesting a new label.'],
  offline: ['Refresh station', 'Use one tab. Check the printer and queue if the last result is unclear.'],
}

function Station({ intent }: { intent?: Intent }) {
  const [checked, select] = useState(false)
  const [result, show] = useState(intent ? '' : 'offline')
  const action = intent?.action ?? 'offline', checking = action === 'confirm'
  const [title, copy] = messages[checking && result === 'busy' ? 'saving' : result || action] ?? messages.offline
  const submitLabel = checking ? 'Confirm check' : action === 'retry' ? 'Resume same request' : 'Print one label'
  async function submit(button: HTMLButtonElement) {
    if (result || !intent) return location.reload()
    button.disabled = true
    show('busy')
    try {
      const response = await fetch(`/${action}`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/json', 'X-Intent': intent.nonce },
        body: JSON.stringify(checking ? { checked: true } : { gym: 'theclimb-seongsu' }),
      })
      const outcome = response.ok ? await response.text() : 'offline'
      if (outcome === 'ready') return location.reload()
      show(outcome)
    } catch { show('offline') }
  }
  return <main class={c.panel}>
    <section role="status">
      <span class={tape.context}>LABEL STATION</span>
      <h1 data-error={['print', 'retry', 'queued', 'busy'].includes(result || action) ? undefined : ''} class={`${tape.dialogTitle} ${c.title}`}>
        <span class={tape.literal}>{title}</span>
        <span class={tape.marker} aria-hidden="true">{title.split(' ').map(word => <span key={word}> <span class={tape.word}>
          {Array.from(word, (letter, i) => <span class={tape.letter} key={word + i}>{letter}</span>)}
        </span></span>)}</span>
      </h1>
      <p class={tape.copy}>{copy}</p>
    </section>
    {!result && <label class={c.choice}><input type="checkbox" checked={checked} onChange={e => select(e.currentTarget.checked)} />
      {checking ? 'I checked the printer and queue' : 'The Climb Seongsu'}</label>}
    <button type="button" class={`${tape.primary} ${c.action}`} disabled={result ? result === 'busy' : !checked}
      onClick={e => submit(e.currentTarget)}>{result ? 'Review status' : submitLabel}</button>
  </main>
}

document.body.className = [checkin, entryTheme, c.wall].join(' ')
fetch('/status', { redirect: 'error', signal: AbortSignal.timeout(5000) }).then(r => r.json())
  .then(intent => render(<Station intent={intent} />, document.body)).catch(() => render(<Station />, document.body))
