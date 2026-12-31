const $ = selector => document.querySelector(selector)

async function template(area) {
  const response = await fetch('../' + area + '/index.html')
  const doc = new DOMParser().parseFromString(await response.text(), 'text/html')
  return doc.querySelector('main')
}

if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
  $('output').textContent = '시뮬레이션 · 준비 중'
  const [entry, tap] = await Promise.all([template('entry'), template('tap')])
  const phones = [
    { id: 'A', email: 'a@example.com', marker: 'M01', unit: 'K01' },
    { id: 'B', email: 'b@example.com', marker: 'M02', unit: 'K01' },
  ]
  let active = phones[0]

  function show() {
    const { unit, email } = active
    for (const phone of phones) $('#' + phone.id).ariaPressed = phone === active
    $('#auth').hidden = !active.auth
    $('#auth span').textContent = 'Google 로그인 대역 · ' + email
    const frame = document.createElement('iframe')
    frame.title = 'ChalkCut 시제품'
    if (unit === 'L01') frame.src = '../clips/index.html?review#L01'
    $('main').replaceChildren(frame)
    if (unit === 'L01') return
    const doc = frame.contentDocument
    doc.documentElement.lang = 'en'
    const style = doc.createElement('link')
    style.rel = 'stylesheet'
    style.href = unit === 'K01' ? '../entry/entry.css' : '../tap/tap.css'
    doc.head.append(style)
    const view = doc.importNode(unit === 'K01' ? entry : tap, true)
    for (const section of view.querySelectorAll('section')) {
      if (section.id.endsWith(unit)) section.hidden = false
      else section.remove()
    }
    doc.body.append(view)
    if (unit === 'C01') {
      const google = doc.querySelector('#google')
      if (active.cancelled) {
        doc.querySelector('#notice').textContent = 'Sign-in canceled.'
        google.textContent = 'Continue with Google'
      }
      google.onclick = () => {
        active.auth = true
        $('#auth').hidden = false
        $('#success').focus()
      }
    }
    if (unit === 'C02') doc.querySelector('#instruction').textContent = 'Tap again.'
    if (unit === 'C04') {
      doc.querySelector('#email').textContent = email
      doc.querySelector('#clips').onclick = () => visit('L01')
    }
  }

  function visit(unit) {
    Object.assign(active, { unit, auth: false })
    show()
  }
  for (const phone of phones) $('#' + phone.id).onclick = () => { active = phone; show() }
  $('#cancel').onclick = () => { active.cancelled = true; visit('C01') }
  $('#success').onclick = () => visit('C02')
  const queue = []
  function printNext() {
    setTimeout(() => {
      const phone = queue.shift()
      const row = document.createElement('li')
      row.textContent = [phone.id, phone.email, phone.marker].join(' · ')
      $('ol').append(row)
      $('ol').scrollTop = $('ol').scrollHeight
      phone.unit = 'C04'
      if (phone === active) show()
      if (queue.length) printNext()
    }, 900)
  }
  $('#tap').onclick = () => {
    if (['K01', 'C01'].includes(active.unit)) return visit('C01')
    if (queue.includes(active)) return
    visit('C03')
    queue.push(active)
    if (queue.length === 1) printNext()
  }
  for (const button of document.querySelectorAll('button')) button.disabled = false
  $('output').textContent = '시뮬레이션'
  show()
}
