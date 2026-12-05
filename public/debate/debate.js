import { styleNames } from '../preparation/preparation.js'

function node(tag, className, text) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = text
  return element
}

function timeText(message, start) {
  const elapsed = Date.parse(message.accepted_at) - Date.parse(start)
  return (elapsed / 1000).toFixed(1) + '초'
}

export function showDebate(root, initial, send) {
  root.innerHTML = `
    <div class="case-heading">
      <div><p class="eyebrow">실시간 공방</p><h1 id="case-heading"></h1></div>
      <button class="secondary" id="show-records" type="button">접수 기록</button>
    </div>
    <div class="clock-frame">
      <span class="clock-label">공통 남은 시간</span>
      <output id="clock" aria-label="공통 남은 시간" aria-live="off">00:30</output>
      <div class="clock-bar" aria-hidden="true"><span></span></div>
      <p id="connect-status" role="status"></p>
    </div>
    <section class="court" aria-label="양측의 저울">
      <div class="beam" aria-hidden="true"></div>
      <div class="court-side side-a" aria-label="A측">
        <div class="side-title"><span class="side-badge">A</span><strong>A측</strong><span class="seat-role"></span></div>
        <div class="rig"><div class="strings" aria-hidden="true"></div><div class="plate"><ol class="paper-stack" aria-label="A측 접수 문장"></ol></div></div>
        <output class="side-count">접수 0건</output>
      </div>
      <div class="judge-center">
        <img src="/assets/justice.svg" alt="눈을 가린 정의의 여신">
        <p class="judge-label"></p>
        <p class="judge-comment" role="status"></p>
      </div>
      <div class="court-side side-b" aria-label="B측">
        <div class="side-title"><span class="side-badge">B</span><strong>B측</strong><span class="seat-role"></span></div>
        <div class="rig"><div class="strings" aria-hidden="true"></div><div class="plate"><ol class="paper-stack" aria-label="B측 접수 문장"></ol></div></div>
        <output class="side-count">접수 0건</output>
      </div>
    </section>
    <form class="panel composer" id="message-form">
      <label for="message-text">보낼 문장</label>
      <div class="compose-controls">
        <textarea id="message-text" rows="2" placeholder="주장이나 근거를 입력해 주세요." required></textarea>
        <button class="primary">보내기</button>
      </div>
      <p id="message-status" role="status"></p>
    </form>
    <dialog id="records" aria-labelledby="records-title">
      <div class="dialog-head"><h2 id="records-title">접수 기록</h2><button class="secondary" id="close-records">닫기</button></div>
      <ol class="record-list"></ol>
    </dialog>`
  const $ = selector => root.querySelector(selector)
  const scene = $('.court')
  const clock = $('#clock')
  const composer = $('#message-form')
  composer.dataset.side = initial.my_side
  const text = $('#message-text')
  const sendButton = composer.querySelector('button')
  let view = initial
  let angle = 0
  let draft = null
  let submitting = false
  let clockAnchor = { now: Date.parse(initial.server_now), local: performance.now() }
  let currentMessages = []
  let draftsVisible = true
  $('#case-heading').textContent = initial.title
  $('.judge-label').textContent = styleNames[initial.preparation.judge_style]
  for (const side of ['A', 'B']) {
    $('.side-' + side.toLowerCase() + ' .seat-role').textContent = initial.my_side === side ? '내 쪽' : '상대'
  }

  function remaining() {
    return Math.max(0, Date.parse(view.deadline_at) - (clockAnchor.now + performance.now() - clockAnchor.local))
  }

  function updateClock() {
    const millis = remaining()
    const seconds = Math.ceil(millis / 1000)
    const content = '00:' + String(seconds).padStart(2, '0')
    if (clock.textContent !== content) clock.textContent = content
    clock.dataset.deadline = view.deadline_at
    $('.clock-bar span').style.width = (millis / 300) + '%'
    sendButton.disabled = submitting || millis <= 0 || !text.value.trim()
    text.readOnly = millis <= 0
    if (millis <= 0 && text.value && draftsVisible) {
      draftsVisible = false
      $('#message-status').textContent = '공방이 끝났어요. 입력한 문장은 미전송 상태예요.'
    }
  }
  const clockTimer = setInterval(updateClock, 80)
  function tilt() {
    const offset = Math.tan(angle * Math.PI / 180) * scene.clientWidth / 3
    scene.style.setProperty('--a-shift', -offset + 'px')
    scene.style.setProperty('--b-shift', offset + 'px')
    scene.style.setProperty('--beam-angle', angle + 'deg')
  }
  const size = new ResizeObserver(tilt)
  size.observe(scene)

  function showRecords() {
    const entries = currentMessages.map(item => {
      const li = node('li', 'record-entry')
      li.dataset.seq = item.seq
      li.append(node('strong', '', item.author_side + '측 · ' + timeText(item, view.started_at)), node('p', '', item.text))
      return li
    })
    $('.record-list').replaceChildren(...entries)
  }
  const dialog = $('#records')
  $('#show-records').addEventListener('click', () => { showRecords(); dialog.showModal() })
  $('#close-records').addEventListener('click', () => dialog.close())
  dialog.addEventListener('close', () => $('#show-records')?.focus())

  function messages(items, animateSequence = null) {
    currentMessages = items
    for (const side of ['A', 'B']) {
      const column = $('.court-side.side-' + side.toLowerCase())
      const received = items.filter(item => item.author_side === side)
      const cards = received.slice(-3).reverse().map(item => {
        const card = node('li', 'paper' + (item.seq === animateSequence ? ' paper-new' : ''))
        card.dataset.seq = item.seq
        card.dataset.side = side
        card.append(node('time', '', timeText(item, view.started_at)), node('p', '', item.text))
        card.title = item.text
        return card
      })
      const stack = column.querySelector('.paper-stack')
      if (Array.from(stack.children).map(card => card.dataset.seq).join(',') !== cards.map(card => card.dataset.seq).join(',')) {
        stack.replaceChildren(...cards)
      }
      column.querySelector('.side-count').textContent = '접수 ' + received.length + '건'
    }
    if (dialog.open) showRecords()
  }

  function update(next) {
    const now = Date.parse(next.server_now)
    const predicted = clockAnchor.now + performance.now() - clockAnchor.local
    if (Number.isFinite(now) && now > predicted) clockAnchor = { now, local: performance.now() }
    view = next
    const evaluation = next.provisional
    angle = evaluation ? (evaluation.lean === 'a' ? -1 : evaluation.lean === 'b' ? 1 : 0) * evaluation.strength * 8 : 0
    tilt()
    $('.judge-comment').textContent = evaluation?.comment ?? '현재 검토 중이에요.'
    updateClock()
  }
  text.addEventListener('input', updateClock)
  text.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault()
      if (!sendButton.disabled) composer.requestSubmit()
    }
  })
  composer.addEventListener('submit', async event => {
    event.preventDefault()
    const value = text.value
    if (submitting || !value.trim() || remaining() <= 0) return
    if (draft?.text !== value) draft = { client_message_id: crypto.randomUUID(), text: value }
    submitting = true
    updateClock()
    $('#message-status').textContent = '접수 확인 중이에요.'
    try {
      await send(draft)
      if (text.value === value) text.value = ''
      draft = null
      if (composer.isConnected) $('#message-status').textContent = '문장을 접수했어요.'
    } catch (error) {
      if (composer.isConnected) $('#message-status').textContent = error.message
    } finally {
      submitting = false
      if (composer.isConnected) updateClock()
    }
  })
  update(initial)
  return { update, messages, draft: () => ({
      text: text.value, client_message_id: draft?.text === text.value ? draft.client_message_id : null
    }),
    forgetSentDraft: id => {
      if (draft?.client_message_id === id) {
        if (text.value === draft.text) text.value = ''
        draft = null
        updateClock()
      }
    },
    connection: value => { $('#connect-status').textContent = value },
    destroy: () => { clearInterval(clockTimer); size.disconnect() } }
}
