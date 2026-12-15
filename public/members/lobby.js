import { action, dialog, el, errorNote, field, judgeImage, judgeNames, link } from '../preparation/public-kit.js'

function filter(name, options) {
  const select = el('select', 'lobby-filter')
  select.setAttribute('aria-label', name + ' 필터')
  for (const [value, label] of [['', '모든 ' + name], ...options]) {
    const option = el('option', '', label)
    option.value = value
    select.append(option)
  }
  return select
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
  const grid = el('div', 'lobby-floor')
  const ticket = el('section', 'lobby-tickets')
  const wallet = el('div', 'ticket-balance')
  const coupon = action('쿠폰 등록', () => member.coupon(), true)
  ticket.append(wallet, coupon)
  function drawWallet() {
    const { account } = member
    wallet.replaceChildren()
    if (account?.active_case_id) {
      wallet.append(link('내 공방으로 돌아가기', '/?case=' + encodeURIComponent(account.active_case_id), 'button'))
    }
    if (account) {
      wallet.append(el('strong', '', '오늘 무료 ' + account.free + '회'), el('strong', '', '추가 ' + account.extra + '장'))
      if (!account.free) wallet.append(el('small', '', '다음 무료 참여는 한국 시간 자정이에요.'))
    } else wallet.append(el('strong', '', '하루 한 판 무료'), el('span', '', '로그인하면 참여할 수 있어요.'))
  }
  member.onChange = drawWallet
  drawWallet()

  const panel = el('section', 'lobby-board')
  const label = el('h2', '', '공개 대기방')
  label.id = 'waiting-rooms-title'
  panel.setAttribute('aria-labelledby', label.id)
  const count = el('span', 'lobby-count', '–')
  const header = el('div', 'board-title')
  const refresh = action('새로고침', () => void load(true), true)
  header.append(label, count, refresh)
  const controls = el('div', 'lobby-filters')
  const judge = filter('판사', Object.entries(judgeNames))
  const round = filter('시간', [1, 2, 3, 4, 5].map(n => [n * 60, n + '분']))
  controls.append(judge, round, el('span', '', '최신순'))
  const error = errorNote()
  const list = el('ul', 'lobby-matches')
  const empty = el('div', 'lobby-empty')
  const status = el('p', 'lobby-list-status', '공개 방을 불러오는 중이에요.')
  status.setAttribute('role', 'status')
  panel.append(header, controls, error, status, list, empty)
  grid.append(panel, form)
  const focusForm = () => {
    title.focus({ preventScroll: true })
    form.scrollIntoView({ block: 'start' })
  }
  root.replaceChildren(hero(() => showCode(), focusForm), ticket, grid)
  let loading = false
  let pending = false
  let stopped = false
  let rooms = []
  let lastSignature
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

  function draw() {
    const visible = rooms.filter(room => (!judge.value || room.judge_style === judge.value) &&
      (!round.value || room.round_seconds === Number(round.value)))
    count.textContent = String(visible.length)
    empty.hidden = visible.length > 0
    if (!visible.length) {
      const clear = action('필터 초기화', () => { judge.value = round.value = ''; draw() }, true)
      empty.replaceChildren(el('strong', '', rooms.length ? '조건에 맞는 공방이 없어요.' : '첫 번째 방장이 되어 보세요!'),
        el('p', '', rooms.length ? '시간이나 판사를 바꿔 보세요.' : '지금 모집 중인 방이 없어요. 주제를 정하고 상대를 기다려 보세요.'),
        rooms.length ? clear : action('새 공방 열기', focusForm, true))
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

  judge.addEventListener('change', draw)
  round.addEventListener('change', draw)
  async function load(manual = false) {
    if (loading || stopped || pending) return
    loading = true
    refresh.setAttribute('aria-busy', 'true')
    if (manual) error.textContent = ''
    try {
      const result = await listRooms()
      if (stopped || pending) return
      const signature = JSON.stringify(result.rooms)
      if (signature !== lastSignature && !manual &&
          (list.contains(document.activeElement) || list.matches(':hover'))) {
        status.textContent = '목록이 바뀌었어요. 새로고침하면 새 방을 확인할 수 있어요.'
        return
      }
      if (signature !== lastSignature) {
        rooms = result.rooms
        lastSignature = signature
        draw()
      }
      status.textContent = ''
    } catch (failure) {
      if (!stopped) status.textContent = failure.message + ' 새로고침을 눌러 주세요.'
    } finally {
      refresh.removeAttribute('aria-busy')
      loading = false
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
      if (!stopped) void load()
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
    if (!document.hidden && !document.querySelector('dialog[open]')) void load()
  }, 10_000)
  return { dirty: () => false, stop() { stopped = true; clearInterval(timer) } }
}
