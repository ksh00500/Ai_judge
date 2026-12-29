import { action, dialog, el, errorNote, heading, impact, judgeAssets, judgeImage, judgeNames, timeDisplay } from '../preparation/public-kit.js'
import { playReversal } from './public-effects.js'

const receipt = seq => String(seq).padStart(2, '0')
const part = (tag, css, children) => {
  const e = el(tag, css)
  e.append(...children)
  return e
}

export function createArena(root, room, { send, now, animate, sound }) {
  root.replaceChildren()
  const duration = Date.parse(room.deadline_at) - Date.parse(room.started_at)
  heading(root, room.title, '공방 진행 중', '남은 시간 동안 상대를 설득해 보세요.')
  const grid = el('div', 'arena-grid')
  const lists = {}
  const trays = {}
  const counts = {}
  const previousTop = { A: 0, B: 0 }
  const tickets = new Map()
  const highlighted = new Set()
  let hydrated = false
  let leader, lastFlip = -Infinity, lastPaper = -Infinity, focusTimer
  const alternate = { mine: false, theirs: false }
  let allRecords = []
  let textArea, submit
  const status = errorNote()

  function original(record, opener) {
    dialog(record.author_side + ' 쪽 · 접수 ' + receipt(record.seq),
      el('p', 'record-text', record.text), opener)
  }
  function sidebar(side) {
    const mine = room.my_side === side
    const aside = el('section', 'side side-' + side.toLowerCase())
    aside.setAttribute('aria-label', side + ' 참가자')
    const title = part('div', '', [el('strong', '', side + ' 쪽 주장'), el('small', '', mine ? '내 자리' : '상대 자리')])
    aside.append(part('header', 'side-head', [el('span', 'stamp', side), title]))
    counts[side] = el('span', '', '0건')
    lists[side] = el('ul', 'messages')
    lists[side].append(el('li', 'empty-log', '아직 접수된 문장이 없어요.'))
    aside.append(part('p', 'log-caption', ['접수한 문장 ', counts[side]]), lists[side])
    const footer = el('div', 'side-footer')
    if (mine) {
      const form = el('form', 'composer')
      const label = el('label', '', '내 주장')
      textArea = el('textarea')
      textArea.rows = 2
      textArea.id = 'public-message'
      label.htmlFor = textArea.id
      textArea.placeholder = '짧게 이유를 적어 보세요…'
      textArea.maxLength = 2000
      textArea.required = true
      submit = el('button', 'button', '문장 보내기')
      submit.type = 'submit'
      const failed = el('ul', 'failed-messages')
      form.append(label, textArea, submit, status, failed)
      async function transmit(message, retryRow) {
        retryRow?.remove()
        try {
          await send(message)
        } catch (error) {
          status.textContent = error.message
          const row = el('li')
          row.append(el('span', '', message.text), action('다시 보내기', () => {
            if (now() < Date.parse(room.deadline_at)) void transmit(message, row)
          }, true))
          failed.append(row)
        }
      }
      form.addEventListener('submit', event => {
        event.preventDefault()
        if (submit.disabled || !textArea.value.trim()) return
        const message = { client_message_id: crypto.randomUUID(), text: textArea.value }
        textArea.value = ''
        textArea.focus()
        status.textContent = ''
        void transmit(message)
      })
      textArea.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
          event.preventDefault()
          if (!submit.disabled) form.requestSubmit()
        }
      })
      footer.append(form)
    }
    aside.append(footer)
    return aside
  }
  function tray(side) {
    trays[side] = el('div', 'stack')
    return part('div', 'tray tray-' + side.toLowerCase(), [el('span', 'suspension'), el('span', 'plate'), trays[side]])
  }

  const timer = el('strong', '', timeDisplay(duration))
  timer.setAttribute('role', 'timer')
  timer.setAttribute('aria-live', 'off')
  const progress = el('i')
  const tilt = el('p', 'tilt-state', '현재 저울 · 균형')
  const highlightStatus = el('p', 'sr-only')
  highlightStatus.setAttribute('role', 'status')
  const scale = part('div', 'scale', [el('span', 'beam'), el('span', 'pivot'), tray('A'), tray('B')])
  const style = room.preparation.judge_style
  const portrait = judgeImage(style, 'hero')
  const normal = portrait.src
  const focus = new Image()
  focus.src = new URL('../assets/faces/' + (judgeAssets[style] ?? 'justice') + '-focus.webp', import.meta.url).href
  function concentrate(ms) {
    if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches || !focus.naturalWidth) return
    clearTimeout(focusTimer)
    portrait.src = focus.src
    focusTimer = setTimeout(() => { portrait.src = normal }, ms)
  }
  const stage = part('section', 'stage', [
    el('div', 'stage-wing left'), el('div', 'stage-wing right'), el('div', 'halo'),
    part('div', 'clock', [el('span', '', '공방 남은 시간'), timer, part('div', 'clock-line', [progress])]),
    portrait,
    el('div', 'judge-stamp', judgeNames[room.preparation.judge_style]), scale, tilt, highlightStatus
  ])
  stage.setAttribute('aria-label', '판사와 양쪽 저울')
  grid.append(sidebar('A'), stage, sidebar('B'))
  const logButton = action('접수 기록', () => {
    const list = el('ol', 'all-records')
    for (const record of allRecords) list.append(el('li', '', record.author_side + ' ' + receipt(record.seq) + ' · ' + record.text))
    if (!list.children.length) list.append(el('li', '', '아직 접수된 문장이 없어요.'))
    dialog('접수 기록', list, logButton)
  }, true)
  root.append(grid, part('div', 'arena-foot', [el('p', '', '마감 전에 접수된 문장이 판결에 들어가요.'), logButton]))

  function updateClock() {
    const remaining = Date.parse(room.deadline_at) - now()
    const time = timeDisplay(remaining)
    if (timer.textContent !== time) timer.textContent = time
    progress.style.setProperty('--left-pct', Math.max(0, Math.min(100, 100 * remaining / duration)) + '%')
    if (submit) submit.disabled = remaining <= 0
  }

  function update(records, provisional) {
    allRecords = records
    const current = now()
    const active = hydrated && !document.hidden && current < Date.parse(room.deadline_at)
    let received
    for (const record of records) {
      if (tickets.has(record.seq)) continue
      // Do not replay a burst of historical deliveries after a reload or missed event.
      if (active && Math.abs(current - Date.parse(record.accepted_at)) < 1800) received = record
      const list = lists[record.author_side]
      list.querySelector('.empty-log')?.remove()
      const button = action('', event => original(record, event.currentTarget))
      button.className = 'message-ticket'
      const detail = el('span', 'ticket-open', '원문 ›')
      const meta = part('span', 'ticket-meta', [part('span', 'ticket-number', [
        el('span', 'speaker-badge', record.author_side), el('span', '', '접수 ' + receipt(record.seq))
      ]), detail])
      button.append(meta, el('span', 'message-text', record.text))
      const row = part('li', 'message-row just-arrived', [button])
      row.dataset.seq = record.seq
      tickets.set(record.seq, { button, detail, side: record.author_side })
      list.append(row)
      list.scrollTop = list.scrollHeight
    }
    if (received && current - lastPaper >= 150) {
      const who = received.author_side === room.my_side ? 'mine' : 'theirs'
      sound?.cue(who + (alternate[who] ? '-b' : '-a'))
      alternate[who] = !alternate[who]
      lastPaper = current
    }
    const hits = []
    for (const seq of provisional?.highlighted_seqs ?? []) {
      const ticket = tickets.get(seq)
      if (!ticket || highlighted.has(seq)) continue
      highlighted.add(seq)
      ticket.button.classList.add('is-highlighted')
      ticket.detail.textContent = 'AI 주목 ›'
      hits.push({ seq, ...ticket })
    }
    for (const side of ['A', 'B']) {
      const items = records.filter(record => record.author_side === side)
      counts[side].textContent = items.length + '건'
      const latest = items.at(-1)
      if (!latest || previousTop[side] === latest.seq) continue
      previousTop[side] = latest.seq
      const stack = trays[side]
      stack.replaceChildren(...items.slice(-3, -1).map(() => el('span', 'note-card back')))
      const top = action('', event => original(latest, event.currentTarget))
      top.className = 'note-card front fresh'
      top.dataset.seq = latest.seq
      top.append(el('span', 'note-mark', side + ' ' + receipt(latest.seq)), el('span', 'note-copy', latest.text))
      stack.append(top)
    }
    for (const side of ['A', 'B']) {
      const top = trays[side].querySelector('.front')
      if (top) top.classList.toggle('is-highlighted', highlighted.has(previousTop[side]))
    }
    const angle = provisional?.lean === 'neutral' ? 0 : Math.min(8, (provisional?.strength ?? 0) * 8)
    const directed = provisional?.lean === 'a' ? -angle : angle
    scale.style.setProperty('--tilt', directed + 'deg')
    scale.style.setProperty('--a-drop', -directed * 4 + 'px')
    scale.style.setProperty('--b-drop', directed * 4 + 'px')
    tilt.textContent = angle ? '잠정 검토 · ' + provisional.lean.toUpperCase() + ' 쪽 근거 우세' : '현재 저울 · 균형'
    if (provisional?.comment) tilt.append(el('small', 'voice', provisional.comment))
    const next = angle > 0 ? provisional.lean : null
    if (active && next && leader && next !== leader && current - lastFlip >= 3000) {
      playReversal(stage, next)
      sound?.cue('pivot')
      concentrate(2200)
      lastFlip = current
    }
    if (next) leader = next
    if (hydrated && hits.length && current < Date.parse(room.deadline_at)) showHighlights(hits)
    hydrated = true
    updateClock()
  }

  function showHighlights(hits) {
    highlightStatus.textContent = 'AI가 주목한 근거 · ' +
      hits.map(({ side, seq }) => side + ' 쪽 접수 ' + receipt(seq)).join(', ')
    sound?.cue('highlight')
    concentrate(2600)
    if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const sides = new Set()
    for (const { side, seq, button } of hits) {
      sides.add(side)
      const top = seq === previousTop[side] ? trays[side].querySelector('.front') : null
      button.classList.add('is-hit')
      top?.classList.add('is-hit')
      setTimeout(() => {
        button.classList.remove('is-hit')
        top?.classList.remove('is-hit')
      }, 850)
    }
    for (const side of sides) {
      const flare = el('span', 'tray-flare')
      flare.setAttribute('aria-hidden', 'true')
      trays[side].before(flare)
      setTimeout(() => flare.remove(), 850)
    }
    impact(stage, '핵심 근거!', { kind: 'highlight', side: sides.size === 1 ? hits[0].side : undefined })
  }
  if (animate) impact(stage, '공방 개시!')
  updateClock()
  return { update, updateClock }
}
