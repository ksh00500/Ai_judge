import { action, api, el, errorNote, heading, link } from './public-kit.js'
import { showPublicSetup } from './public-setup.js'
import { installSound } from './public-sound.js'
import { createArena } from '../debate/public-arena.js'
import { showPublicReview, showPublicVerdict } from '../verdict/public-verdict.js'
import { showPublicList, showPublicDetail, showPublicPublication } from '../publication/public-views.js'
import { showModeration } from '../moderation/public-moderation.js'

const root = document.querySelector('#main')
root.className = 'layout'
root.tabIndex = -1
const header = document.querySelector('.site-header')
header.className = 'header'
const nav = el('nav')
nav.setAttribute('aria-label', '서비스')
const membership = document.documentElement.dataset.membership === 'on'
const roomsUrl = membership ? '/rooms' : '/'
nav.append(link('공방 목록', roomsUrl, ''), link('공개 판결', '/public', ''))
for (const item of nav.children) {
  if (item.pathname === location.pathname) item.setAttribute('aria-current', 'page')
}
header.querySelector('.header-actions').prepend(nav)
header.querySelector('.edition').remove()
const sound = installSound(header)
const footer = document.querySelector('#mode-description')
const openAi = document.documentElement.dataset.evaluationMode === 'openai'
footer.textContent = '친구와 하는 AI 판결 놀이'
if (openAi) {
  const notice = document.querySelector('#ai-data-notice')
  notice.textContent = '보낸 문장과 참고 자료를 OpenAI로 검토해요. 개인정보는 입력하지 마세요.'
  notice.hidden = false
}

const params = new URLSearchParams(location.search)
let member
let caseId = params.get('case')
let base = caseId ? '/c/' + encodeURIComponent(caseId) : ''
let room
let anchor = { server: Date.now(), local: performance.now() }
const now = () => anchor.server + performance.now() - anchor.local
let arena, review, setup, stream
let openingDraft
let key
let refreshPromise
let requested = false
let forceRender = false
let target = 0
let through = 0
const log = new Map()
const all = () => [...log.values()].sort((a, b) => a.seq - b.seq)
const animations = new Set()
let freshCreate
function animateOnce(kind, id, eligible = true) {
  const marker = 'ai-judge:' + kind + ':' + caseId + ':' + id
  let seen = animations.has(marker)
  try {
    seen ||= sessionStorage.getItem(marker) === '1'
    sessionStorage.setItem(marker, '1')
  } catch {}
  animations.add(marker)
  return eligible && !seen
}

const banner = errorNote()
banner.classList.add('connection-banner')
root.before(banner)

function errorView(error) {
  sound.enter('idle')
  setup?.stop()
  root.replaceChildren()
  heading(root, '공방을 열 수 없어요', '')
  const panel = el('section', 'panel')
  panel.append(el('p', '', error.message), link('공방 목록으로', roomsUrl))
  if (member && ['SESSION_REQUIRED', 'LOGIN_REQUIRED'].includes(error.code)) {
    panel.prepend(action(member.emailAuth ? '로그인' : 'Google 로그인', () => member.login()))
  } else if (member && error.code === 'NO_TICKETS') {
    panel.prepend(action('쿠폰 등록', () => member.coupon()))
  }
  root.append(panel)
}

function updateTime(serverNow) {
  const parsed = Date.parse(serverNow)
  if (Number.isFinite(parsed)) anchor = { server: parsed, local: performance.now() }
}

function subscribe() {
  if (stream || !room) return
  const eventSource = new EventSource('/api/v2' + base + '/events?after=' + room.last_event_id)
  stream = eventSource
  eventSource.addEventListener('message.accepted', event => {
    const message = JSON.parse(event.data)
    target = Math.max(target, message.seq)
    updateTime(message.server_now)
    void syncCards()
  })
  for (const name of ['preparation.updated','debate.started','debate.closed','verdict.updated','judgment.provisional']) {
    eventSource.addEventListener(name, () => void refresh())
  }
  eventSource.addEventListener('resync_required', () => {
    eventSource.close()
    stream = undefined
    void refresh()
  })
  eventSource.onerror = () => { banner.textContent = '연결을 복구하고 있어요.' }
  eventSource.onopen = () => { banner.textContent = '' }
}

let readingMessages
function fetchMessages() {
  if (!readingMessages) {
    readingMessages = (async () => {
      while (target > through) {
        const limit = target
        const result = await api(base + '/messages?after_seq=' + through + '&through_seq=' + limit)
        for (const entry of result.items) log.set(entry.seq, entry)
        through = result.next_after_seq ?? limit
      }
    })().finally(() => { readingMessages = undefined })
  }
  return readingMessages
}

async function syncCards() {
  if (!arena || room?.phase !== 'live') return refresh()
  try {
    await fetchMessages()
    arena?.update(all(), room.provisional)
  } catch {
    void refresh()
  }
}
const syncAction = (path, method, data) => api(base + path, method, data).then(() => refresh(true))

let guestPresent = false
async function paint(force) {
  if (room.phase === 'preparing') {
    sound.enter('lobby')
    if (room.b_joined && !guestPresent && (key || room.my_side === 'B')) sound.cue('join')
    guestPresent = room.b_joined
    // A peer sending their opening must not replace a live IME, selection or click target.
    const { ready, ...settings } = room.preparation
    const next = 'preparing:' + JSON.stringify([room.b_joined, settings, ready[room.my_side], member?.account?.free])
    if (!force && next === key) {
      setup.updateReady(ready)
      return
    }
    if (!force && setup?.dirty()) return
    key = next
    setup = showPublicSetup(root, { room, openingDraft, editOpening: value => { openingDraft = value },
      member,
      leave: async () => {
        await api(base + '/leave', 'POST', {})
        stream?.close()
        location.replace('/')
      },
      patch: value => syncAction('/preparation', 'PATCH', value),
      invite: async () => {
        const issued = await api(base + '/invite', 'POST', {})
        return { url: location.origin + '/?case=' + caseId + '#invite=' + issued.invite_code,
          code: issued.room_code }
      },
      confirm: (revision, value) => syncAction('/common-confirmation/me', 'PUT', { common_revision: revision, confirmed: value }),
      ready: (revision, value, openingText, useExtra) => syncAction('/readiness/me', 'PUT', {
        preparation_revision: revision, ready: value, ...(value && { opening_text: openingText }),
        ...(value && useExtra && { use_extra: true })
      })
    })
    return
  }
  setup = null
  if (room.phase === 'live') {
    if (key !== 'live') {
      if (member) void member.refresh().catch(() => {})
      const animate = animateOnce('opening', room.started_at, now() - Date.parse(room.started_at) < 1500)
      const deadline = Date.parse(room.deadline_at)
      sound.enter('arena', { animate, clock: () => (deadline - now()) / 1000,
        duration: (deadline - Date.parse(room.started_at)) / 1000 })
      arena = createArena(root, room, { now, animate, sound, send: async message => {
        const receipt = await api(base + '/messages', 'POST', message)
        updateTime(receipt.server_now)
        target = Math.max(target, receipt.seq)
        await syncCards()
      } })
      key = 'live'
    }
    arena.update(all(), room.provisional)
    return
  }
  const state = await api(base + '/verdict')
  arena = null
  if (state.verdict) {
    if (key === state.verdict.judgment_id) return
    if (member) void member.refresh().catch(() => {})
    key = state.verdict.judgment_id
    review = null
    const animate = animateOnce('verdict', key)
    sound.enter('verdict', { animate: animate && !!state.verdict.ratio })
    showPublicVerdict(root, room, state.verdict, { source: ref => api(base + '/verdict/sources/' + ref),
      records: all, animate, sound })
  } else {
    const signature = 'review:' + JSON.stringify([state.evaluation, through])
    if (signature === key) return
    key = signature
    sound.enter('review')
    review = showPublicReview(root, room, state.evaluation, { now, records: all, retry: job =>
      syncAction('/verdict/retry', 'POST', { close_id: job.close_id, failed_attempt: job.attempt, request_id: crypto.randomUUID() }) })
  }
}

function refresh(force = false) {
  requested = true
  forceRender ||= force
  if (!refreshPromise) {
    refreshPromise = (async () => {
      while (requested) {
        requested = false
        const rerender = forceRender
        forceRender = false
        try {
          room = await api(base)
          updateTime(room.server_now)
          target = Math.max(target, room.last_message_seq)
          await fetchMessages()
          await paint(rerender)
          subscribe()
          banner.textContent = ''
          failedPolls = 0
        } catch (error) {
          if (['SESSION_REQUIRED','LOGIN_REQUIRED','NOT_FOUND'].includes(error.code)) {
            stream?.close()
            errorView(error)
            stopped = true
            clearTimeout(polling)
          } else {
            failedPolls += 1
            banner.textContent = error.message
          }
        }
      }
    })().finally(() => { refreshPromise = undefined })
  }
  return refreshPromise
}

let polling
let failedPolls = 0
let stopped = false
async function participant() {
  if (!member) {
    await api('/session', 'POST', {})
    const logout = document.querySelector('#logout')
    logout.hidden = false
    logout.addEventListener('click', async () => {
      try { await api('/session/logout', 'POST', {}); setup?.stop(); stream?.close(); location.assign('/public') }
      catch (error) { banner.textContent = error.message }
    })
  }
  if (!caseId) {
    sound.enter('lobby')
    let entering = false
    async function enter(work) {
      if (entering) throw new Error('진행 중인 공방 요청을 마칠 때까지 기다려 주세요.')
      entering = true
      try { return await work() }
      catch (error) { entering = false; throw error }
    }
    async function enterCase(id) {
      setup.stop()
      member?.enterRoom()
      caseId = id
      base = '/c/' + encodeURIComponent(id)
      history.replaceState(null, '', '/?case=' + encodeURIComponent(id))
      await refresh(true)
      startTimers()
    }
    setup = showPublicSetup(root, {
      member,
      joinCode: code => enter(async () => {
        const joined = await api('/rooms/join-code', 'POST', { code })
        await enterCase(joined.case_id)
      }),
      listRooms: (query = '') => api('/rooms' + query),
      joinRoom: id => enter(async () => {
        await api('/c/' + encodeURIComponent(id) + '/join-public', 'POST', {})
        await enterCase(id)
      }),
      create: (title, judge, listedPublicly, roundSeconds) => enter(async () => {
        if (!freshCreate || freshCreate.title !== title || freshCreate.listed_publicly !== listedPublicly ||
            freshCreate.round_seconds !== roundSeconds || (member && freshCreate.judge_style !== judge)) {
          freshCreate = { title, listed_publicly: listedPublicly, round_seconds: roundSeconds, create_id: crypto.randomUUID(),
            ...(member && { judge_style: judge }) }
        }
        const created = await api('/cases', 'POST', freshCreate)
        const createdBase = '/c/' + created.case_id
        if (!member && judge !== 'standard') await api(createdBase + '/preparation', 'PATCH', {
          expected_revision: created.preparation.revision, judge_style: judge
        })
        await enterCase(created.case_id)
      })
    })
    return
  }
  const invitation = new URLSearchParams(location.hash.slice(1)).get('invite')
  if (invitation) {
    if (member && !member.account) {
      root.replaceChildren()
      heading(root, '친구가 초대했어요', '공방 초대', '로그인하면 초대받은 방으로 돌아와요. 입장만으로는 참여권을 쓰지 않아요.')
      const choices = el('div', 'lobby-actions')
      choices.append(action('로그인하고 입장하기', () => member.login()), link('공방 목록으로', roomsUrl))
      root.append(choices)
      return
    }
    await api(base + '/join', 'POST', { invite_code: invitation })
    history.replaceState(null, '', location.pathname + location.search)
  }
  await refresh(true)
  startTimers()
}

function startTimers() {
  function schedulePoll() {
    if (stopped) return
    const afterReview = room?.phase === 'closed' && now() >= Date.parse(room.deadline_at) + 15_000
    const baseDelay = afterReview ? 5000 : 2000
    const interval = Math.min(15_000, baseDelay * 2 ** Math.min(3, failedPolls))
    polling = setTimeout(async () => {
      await refresh()
      schedulePoll()
    }, interval)
  }
  schedulePoll()
  setInterval(() => {
    arena?.updateClock()
    sound.tick()
    review?.updateClock()
    if (room?.phase === 'closed' && key?.startsWith('review:') && !refreshPromise &&
        now() - Date.parse(room.deadline_at) >= 15_000 &&
        now() - Date.parse(room.deadline_at) < 15_300) void refresh()
  }, 125)
}

try {
  if (membership) {
    const { mountMember } = await import('../members/member.js')
    member = await mountMember(header, banner)
  }
  if (member?.redirecting) {
    root.textContent = '공방으로 돌아가는 중이에요.'
  } else if (membership && (location.pathname === '/admin' || params.get('admin') === '1')) {
    if (member.account?.admin) {
      const { showAdmin } = await import('../members/admin.js')
      await showAdmin(root)
    } else {
      root.replaceChildren(el('h1', '', '관리자 전용 화면입니다.'), link('공방 목록으로', roomsUrl))
    }
  } else if (location.pathname === '/public') await showPublicList(root)
  else if (location.pathname.startsWith('/p/')) await showPublicDetail(root, location.pathname.slice(3))
  else if (location.pathname === '/moderation') showModeration(root)
  else if (caseId && params.get('publication') === '1') await showPublicPublication(root, base, caseId)
  else await participant()
} catch (error) { errorView(error) }
