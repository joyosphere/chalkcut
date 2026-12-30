import { draw } from '../wall.mjs'

const wall = new ResizeObserver(([{ target }]) => draw(target))
document.body.classList.toggle('review', new URLSearchParams(location.search).has('review'))
const $ = selector => document.querySelector(selector)
const feed = $('#feed'), demo = $('details'), player = $('#player'), video = $('video'), seek = $('input')
const save = $('#save'), share = $('#share'), prepared = new Set()
const days = ['11/26 THU', '11/25 WED'], times = list => list.map(c => c.time).join(', ')
let clips, selected, selecting, current, issue, partial, timer, away
const allowed = c => c.owner && c.hours < 168
const notices = { Loading: '<p>Loading clips…</p>', Error: '<p>Couldn’t load your clips. <button>Try again</button></p>' }
function reset(unit) {
  clips = Array.from({ length: unit === 'L01' ? 0 : 10 }, (_, i) => ({
    id: 'c' + i, date: days[Math.floor(i / 5)], time: '19:' + (36 - i), owner: true, hours: 0, pending: i === 2
  }))
  issue = ''; partial = false; feed.scrollTop = 0; clearSelection()
  selecting = unit === 'L04' || unit === 'L05'
  render()
  if (unit === 'L03') openClip(clips[0])
  if (unit === 'L05') { selected = clips.slice(0, 2); prepare() }
}
function clearSelection() {
  selected = []; selecting = false; prepared.clear(); $('#attempt').textContent = ''
  share.hidden = save.hidden = true; $('#payload').textContent = $('#save p').textContent = ''
}
function render() {
  const list = issue || away ? [] : clips.filter(allowed)
  if (current && !list.includes(current)) { closeClip(); feed.focus() }
  selected = selected.filter(c => list.includes(c))
  for (const c of prepared) if (!selected.includes(c)) prepared.delete(c)
  if (away || issue || (share.hidden && (!list.length || (!save.hidden && !selected.length)))) clearSelection()
  const focus = document.activeElement.id, y = feed.scrollTop
  $('#select').hidden = !list.length; $('#select').textContent = selecting ? 'Done' : 'Select'
  feed.innerHTML = '<h1>Your clips</h1>' + (notices[issue] || (issue || list.length ? '' :
    '<article><svg aria-hidden="true"></svg><b>No clips yet.</b><p>Your first clip will appear here after you climb.</p></article>'))
  wall.disconnect()
  const svg = feed.querySelector('article svg')
  if (svg) { draw(svg); wall.observe(svg) }
  for (const day of days) {
    const group = list.filter(c => c.date === day), ready = group.filter(c => !c.pending)
    if (!group.length) continue
    const all = ready.length && ready.every(c => selected.includes(c)), section = document.createElement('section')
    section.innerHTML = `<h2>${day} · The Climb Seongsu ${selecting && ready.length ? '<button id="day' + days.indexOf(day) + '">' + (all ? 'Deselect all' : 'Select all') + '</button>' : ''}</h2><div></div>`
    const toggle = section.querySelector('button')
    if (toggle) toggle.onclick = () => { selected = all ? [] : ready; render() }
    for (const c of group) {
      const card = document.createElement('button')
      card.id = c.id; card.disabled = c.pending
      card.innerHTML = `<img alt="" src="../../nfc-wall.svg"><samp>${c.pending ? 'Preparing' : '0:08'}</samp>`
      if (c.pending) card.insertAdjacentHTML('beforeend', '<span class="pending-dots" aria-hidden="true"><i></i><i></i><i></i></span>')
      card.ariaLabel = day + ' ' + c.time + (c.pending ? ' Preparing' : selecting ? ' Select clip' : ' Play clip')
      if (selecting && !c.pending) card.ariaPressed = selected.includes(c)
      card.onclick = () => {
        if (!selecting) return openClip(c)
        selected = selected.includes(c) ? selected.filter(x => x !== c) : [...selected.filter(x => x.date === day), c]
        render()
      }
      section.lastChild.append(card)
    }
    feed.append(section)
  }
  $('main footer').hidden = !selecting; $('#download').disabled = !selected.length; $('#count').textContent = selected.length + ' selected'
  if (!save.hidden) showBatch()
  if (!share.hidden) $('#payload').textContent = times(selected)
  $('main').inert = !!current || !save.hidden || !share.hidden
  $('#unit').textContent = issue || (partial ? 'Partial failure armed' : current ? 'L03' : !save.hidden || !share.hidden ? 'L05' : selecting ? 'L04' : list.length ? 'L02' : 'L01')
  feed.scrollTop = y; document.getElementById(focus)?.focus({ preventScroll: true })
  if (issue || away || $('main').inert) { clearTimeout(timer); timer = null }
  else timer ||= setTimeout(() => {
    timer = null; clips.forEach(c => c.pending = false); render()
  }, 5000)
}
async function openClip(c) {
  current = c; player.hidden = false; $('#label').innerText = c.date + ' · ' + c.time + '\nThe Climb Seongsu'
  render(); $('#close').focus()
  const blob = await fetch('wall.mp4').then(r => r.blob())
  if (current === c) video.src = URL.createObjectURL(blob)
}
function closeClip() {
  const id = current.id
  video.pause(); URL.revokeObjectURL(video.src); video.removeAttribute('src'); video.load()
  player.hidden = true; current = null; $('#label').textContent = ''
  $('main').inert = false; document.getElementById(id)?.focus({ preventScroll: true })
}
$('#close').onclick = () => { closeClip(); render() }
$('#play').onclick = () => video.paused ? video.play() : video.pause()
video.onplay = () => $('#play').textContent = 'Pause'
video.onpause = video.onended = () => $('#play').textContent = 'Play'
seek.oninput = () => video.currentTime = seek.value
video.ontimeupdate = () => { seek.value = video.currentTime; $('footer samp').textContent = '0:0' + Math.floor(video.currentTime) + ' / 0:08' }
$('#select').onclick = () => { if (selecting) clearSelection(); else selecting = true; render() }
function prepare() {
  const batch = selected.filter(c => !prepared.has(c))
  $('#attempt').textContent = times(batch)
  for (const c of partial ? batch.slice(0, Math.ceil(batch.length / 2)) : batch) prepared.add(c)
  partial = false; save.hidden = false; render(); $('#prepare').focus()
}
function showBatch() {
  const failed = prepared.size < selected.length
  $('#save p').textContent = failed ? 'Some clips couldn’t be prepared.' : 'Choose Save Video in your share menu.'
  $('#prepare').textContent = failed ? 'Retry failed clips' : 'Open share menu'
  $('#prepare').onclick = failed ? prepare : () => { save.hidden = true; share.hidden = false; render(); $('#cancel').focus() }
}
$('#download').onclick = prepare
$('#back').onclick = $('#cancel').onclick = () => {
  const valid = selected
  clearSelection(); selected = valid; selecting = !!valid.length; render()
  if (selecting) $('#download').focus(); else feed.focus()
}
$('nav').onclick = e => {
  if (!e.target.matches('button')) return
  const action = e.target.textContent, first = current || selected[0] || clips.find(allowed)
  demo.open = false
  if (action.startsWith('L0')) return reset(action)
  if (action === 'Revoke' && first) (selected.at(-1) || first).owner = false
  if (action === 'Expire one' && first) first.hours = 168
  if (action === 'Expire all') clips.forEach(c => c.hours = 168)
  if (action === 'Partial failure') partial = true
  if (action in notices) issue = action
  if (action === 'Session expired') {
    clips = []; issue = 'Mock destination: H01'; render()
    return window.dispatchEvent(new CustomEvent('nfc:go', { detail: { unit: 'H01' } }))
  }
  render()
}
feed.onclick = e => { if (issue && e.target.matches('button')) { issue = ''; render(); feed.focus() } }
window.onpagehide = () => { away = true; render() }
window.onpageshow = () => { if (away) { away = false; render() } }
document.onvisibilitychange = () => document.hidden ? window.onpagehide() : window.onpageshow()
reset(location.hash.slice(1))
