import { action, dialog, el, errorNote, field, judgeImage, judgeNames, link } from '../preparation/public-kit.js'

import { icon, picker } from '../preparation/public-picker.js'

function roomTools(change) {
  const controls = el('div', 'lobby-filters')
  const judge = picker('판사 필터', 'judge', [['', '모든 판사'], ...Object.entries(judgeNames)])
  const round = picker('시간 필터', 'clock', [['', '모든 시간'], ...[1, 2, 3, 4, 5].map(n => [n * 60, n + '분'])])
  const order = picker('공방 정렬', 'sort', [
    ['newest', '최신순', '방금 열린 공방부터'], ['oldest', '오래 기다린 순', '먼저 문을 연 공방부터'],
    ['shortest', '짧은 시간순', '1분부터 5분까지'], ['longest', '긴 시간순', '5분부터 1분까지']
  ], 'newest')
  const search = el('div', 'room-search')
  const input = el('input')
  input.type = 'search'
  input.placeholder = '공방 주제 검색'
  input.autocomplete = 'off'
  input.maxLength = 80
  input.setAttribute('aria-label', input.placeholder)
  const clear = action('', () => { input.value = ''; input.focus(); update() })
  clear.setAttribute('aria-label', '검색어 지우기')
  clear.append(icon('close'))
  clear.hidden = true
  function update(delay = 0) {
    clear.hidden = !input.value
    change(delay)
  }
  input.addEventListener('input', event => { if (!event.isComposing) update(300) })
  input.addEventListener('compositionend', () => update(300))
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) update() })
  for (const pick of [judge, round, order]) pick.addEventListener('change', () => update())
  search.append(icon('search'), input, clear)
  controls.append(search, judge, round, order)
  return {
    controls,
    query() {
      const params = new URLSearchParams()
      if (judge.value) params.set('judge', judge.value)
      if (round.value) params.set('seconds', round.value)
      if (order.value !== 'newest') params.set('sort', order.value)
      if (input.value.trim()) params.set('q', input.value.trim())
      return params.size ? '?' + params : ''
    },
    filtered: () => judge.value || round.value || input.value.trim(),
    reset() {
      input.value = judge.value = round.value = ''
      update()
      input.focus()
    }
  }
}

function hero(openCode, makeRoom) {
  const stage = el('section', 'lobby-hero')
  const intro = el('div', 'lobby-intro')
  const title = el('h1', '', '친구와 ')
  title.append(el('em', '', '한 판!'))
  const start = action('새 공방 열기', makeRoom)
  const controls = el('div', 'lobby-actions')
  controls.append(start, action('방 코드로 입장', openCode, true))
  intro.append(el('span', 'lobby-kicker', 'JUDGEFIGHT  /  1 VS 1'), title,
    el('p', '', '두 사람의 주장, AI 판사의 판결. 누가 더 설득력 있을까요?'), controls)
  const cast = el('div', 'lobby-cast')
  cast.setAttribute('aria-hidden', 'true')
  for (const style of ['gamer', 'standard', 'detective']) cast.append(judgeImage(style, 'cast-' + style))
  stage.append(intro, cast)
  return stage
}

export function showLobby(member, { root, form, title, visibility, duration, listRooms, joinRoom, joinCode }) {
  document.body.classList.add('in-lobby')
  const directory = location.pathname === '/rooms'
  const grid = el('div', directory ? 'rooms-floor' : 'lobby-floor')
  const ticket = el('section', 'lobby-tickets')
  const wallet = el('div', 'ticket-balance')
  const coupon = action('쿠폰 등록', () => member.coupon(), true)
  coupon.prepend(icon('ticket'))
  ticket.append(wallet, coupon)
  function drawWallet() {
    const { account } = member
    wallet.replaceChildren()
    if (account?.active_case_id) {
      wallet.append(link('내 공방으로 돌아가기', '/?case=' + encodeURIComponent(account.active_case_id), 'button'))
    }
    if (account) {
      const free = el('strong', 'ticket-free', '무료 ' + account.free + '/3')
      const meter = el('span', 'ticket-meter')
      meter.setAttribute('aria-hidden', 'true')
      for (let i = 0; i < 3; i++) meter.append(el('i', i < account.free ? 'filled' : ''))
      free.prepend(meter)
      wallet.append(free, el('strong', '', '추가 ' + account.extra + '장'),
        el('small', '', '한국 시간 자정마다 1장 충전 · 최대 3장'))
    } else wallet.append(el('strong', '', '매일 무료 참여권 1장'), el('span', '', '로그인하면 최대 3장까지 모을 수 있어요.'))
  }
  member.onChange = drawWallet
  drawWallet()
  const panel = el('section', 'lobby-board')
  const label = el('h2', '', directory ? '공개 대기방' : '새로 열린 공방')
  label.id = 'waiting-rooms-title'
  panel.setAttribute('aria-labelledby', label.id)
  const count = el('span', 'lobby-count', '–')
  const header = el('div', 'board-title')
  const refresh = action('새로고침', () => { error.textContent = ''; void load(true) }, true)
  refresh.prepend(icon('refresh'))
  const allRooms = link('전체 보기', '/rooms', 'browse-link')
  allRooms.append(icon('forward'))
  header.append(label, count, directory ? refresh : allRooms)
  const error = errorNote()
  const list = el('ul', 'lobby-matches')
  const empty = el('div', 'lobby-empty')
  const status = el('p', 'lobby-list-status', '공개 방을 불러오는 중이에요.')
  status.setAttribute('role', 'status')
  const tools = directory ? roomTools(change) : null
  panel.append(header)
  if (tools) panel.append(tools.controls)
  panel.append(error, status, list, empty)
  grid.append(panel)
  const focusForm = () => {
    title.focus({ preventScroll: true })
    form.scrollIntoView({ block: 'start' })
  }
  form.id = 'create'
  if (directory) {
    document.title = '공방 목록 · Judgefight'
    const mast = el('section', 'rooms-mast')
    const name = el('div')
    name.append(el('span', 'lobby-kicker', 'JUDGEFIGHT  /  MATCH LOBBY'), el('h1', '', '공방 목록'))
    const actions = el('div', 'lobby-actions')
    actions.append(action('방 코드로 입장', () => showCode(), true), link('새 공방 열기', '/#create', 'button'))
    mast.append(name, actions)
    root.replaceChildren(mast, ticket, grid)
  } else {
    grid.append(form)
    root.replaceChildren(hero(() => showCode(), focusForm), ticket, grid)
    if (location.hash === '#create') focusForm()
  }
  let pending = false
  let stopped = false
  let rooms = []
  let lastSignature
  let generation = 0
  let scheduled
  let loading = false
  let timer
  const intent = member.pending.intent
  if (intent?.create) {
    const draft = intent.create
    title.value = draft.title
    visibility.checked = draft.listed
    duration.value = String(draft.duration)
    const choice = [...form.elements.judge].find(item => item.value === draft.judge)
    if (choice) choice.checked = true
    focusForm()
  }
  if (intent?.code) showCode(intent.code)

  function draw(more) {
    const visible = directory ? rooms : rooms.slice(0, 3)
    count.textContent = String(rooms.length) + (more ? '+' : '')
    empty.hidden = visible.length > 0
    if (!visible.length) {
      const filtered = tools?.filtered()
      empty.replaceChildren(el('strong', '', filtered ? '조건에 맞는 공방이 없어요.' : '아직 기다리는 상대가 없어요.'),
        el('p', '', filtered ? '검색어나 필터를 바꿔 보세요.' : '주제를 정하고 공개 방을 열어 첫 상대를 만나 보세요.'))
      if (filtered) empty.append(action('필터 초기화', tools.reset, true))
      else if (directory) empty.append(link('새 공방 열기', '/#create'))
    }
    list.replaceChildren(...visible.map(room => {
      const row = el('li')
      const match = el('button', 'lobby-match')
      match.type = 'button'
      match.setAttribute('aria-label', '입장: ' + room.title)
      match.dataset.room = room.case_id
      const info = el('span', 'match-info')
      const summary = el('span', 'match-meta')
      summary.append(el('strong', '', '모집 중 1/2'), el('span', '', judgeNames[room.judge_style]),
        el('span', '', room.round_seconds / 60 + '분'))
      info.append(el('strong', 'match-title', room.title), summary)
      match.append(judgeImage(room.judge_style), info, el('span', 'match-enter', '입장'))
      match.addEventListener('click', () => void enter(room.case_id))
      row.append(match)
      return row
    }))
  }

  function change(delay) {
    error.textContent = ''
    generation++
    clearTimeout(scheduled)
    list.inert = true
    list.setAttribute('aria-busy', 'true')
    status.textContent = '조건에 맞는 방을 찾고 있어요.'
    scheduled = setTimeout(() => void load(true), delay)
  }

  async function load(manual = false) {
    if (stopped || pending || (!manual && (loading || list.inert))) return
    clearTimeout(scheduled)
    const version = ++generation
    loading = true
    refresh.setAttribute('aria-busy', 'true')
    try {
      const query = tools?.query() ?? ''
      const result = await listRooms(query)
      if (stopped || pending || version !== generation) return
      const signature = JSON.stringify([query, result])
      if (lastSignature && signature !== lastSignature && !manual &&
          (list.contains(document.activeElement) || list.matches(':hover'))) {
        status.textContent = directory ? '목록이 바뀌었어요. 새로고침을 눌러 주세요.' : '전체 보기에서 최신 공방을 확인하세요.'
        return
      }
      if (signature !== lastSignature) {
        rooms = result.rooms
        lastSignature = signature
        draw(result.has_more)
      }
      status.textContent = directory && result.has_more ? '정렬 순서대로 30개를 표시해요. 주제로 검색하면 더 찾을 수 있어요.' : ''
    } catch (failure) {
      if (!stopped && version === generation) {
        status.textContent = failure.message + (directory ? ' 새로고침을 눌러 주세요.' : '')
        if (manual) {
          lastSignature = null
          list.replaceChildren()
          count.textContent = '–'
          empty.hidden = true
        }
      }
    } finally {
      if (version === generation) {
        list.inert = false
        list.removeAttribute('aria-busy')
        refresh.removeAttribute('aria-busy')
        loading = false
      }
    }
  }

  async function enter(id) {
    if (pending || stopped || !member.canPlay({ join: id })) return
    pending = true
    list.setAttribute('aria-busy', 'true')
    error.textContent = ''
    try { await joinRoom(id) }
    catch (failure) {
      error.textContent = failure.status === 404
        ? '공방이 닫혔거나 다른 참가자가 먼저 입장했어요. 다른 방을 골라 주세요.' : failure.message
      if (failure.code === 'NO_TICKETS' || failure.code === 'ACCOUNT_BUSY') await member.refresh().catch(() => {})
    } finally {
      pending = false
      list.removeAttribute('aria-busy')
      if (!stopped) void load(true)
    }
  }

  function showCode(value = '') {
    const entry = el('form', 'member-code')
    const code = field('방 코드', { required: true, max: 10, value })
    code.input.autocapitalize = 'characters'
    code.input.spellcheck = false
    const note = errorNote()
    const submit = el('button', 'button', '입장하기')
    submit.type = 'submit'
    entry.append(el('p', '', '방장에게 받은 8자리 코드를 입력하세요.'), code.label, note, submit)
    entry.addEventListener('submit', async event => {
      event.preventDefault()
      const value = code.input.value.replace(/[\s-]/g, '').toUpperCase()
      note.textContent = ''
      if (!/^[A-Z0-9]{8}$/.test(value)) {
        note.textContent = '영문과 숫자로 된 8자리를 확인해 주세요.'
        return
      }
      const modal = entry.closest('dialog')
      if (!member.canPlay({ code: value })) { modal.close(); return }
      submit.disabled = true
      try { await joinCode(value); modal.close() }
      catch (failure) { note.textContent = failure.status === 404 ? '코드가 만료됐거나 입장이 마감됐어요.' : failure.message }
      finally { submit.disabled = false }
    })
    dialog('방 코드로 입장', entry)
    code.input.focus()
  }
  void load().then(() => {
    if (member.account && intent?.join && !stopped) void enter(intent.join)
  })
  timer = setInterval(() => {
    if (!document.hidden && !document.querySelector('dialog[open], .pick-trigger[aria-expanded=true]')) void load()
  }, 10_000)
  return { dirty: () => false, stop() { stopped = true; clearTimeout(scheduled); clearInterval(timer) } }
}
