import { showEntry, showPreparation } from './preparation/preparation.js'
import { showDebate } from './debate/debate.js'
import { showVerdict } from './verdict/verdict.js'

const root = document.querySelector('#main')
const logout = document.querySelector('#logout')
const logoutError = document.querySelector('#logout-error')
const defaultMode = document.documentElement.dataset.evaluationMode
const prefix = '/api/v1/cases'
const subscriptionTypes = ['preparation.updated', 'debate.started', 'message.accepted', 'judgment.provisional', 'debate.closed', 'verdict.updated', 'resync_required']
const params = new URLSearchParams(location.search)
let caseId = params.get('case')
let current
let screen
let stream
let recovery
let restoring = false
let verdictBusy = false
let verdictAgain = false
let unsent
let cursor = 0
let createDraft
let exited = false
const records = new Map()

async function api(path, method = 'GET', data) {
  const options = method === 'GET' ? { cache: 'no-store' } : {
    method, cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  }
  let response
  try { response = await fetch(path, options) }
  catch { throw new Error('연결이 끊겼어요. 다시 시도해 주세요.') }
  const body = await response.json()
  if (!response.ok) {
    const error = new Error(body.error?.message ?? '잠시 뒤 다시 시도해 주세요.')
    error.code = body.error?.code
    throw error
  }
  return body
}
const casePath = (tail = '') => prefix + '/' + encodeURIComponent(caseId) + tail
const sortedRecords = () => [...records.values()].sort((first, next) => first.seq - next.seq)
function refreshRecords(animation) { screen?.messages?.(sortedRecords(), animation) }

function showEvaluationMode(mode = defaultMode) {
  const live = mode === 'openai'
  document.querySelector('.edition').textContent = live ? 'OpenAI API 시험' : '가상 사건 검수'
  document.querySelector('#mode-description').textContent = live ? '가상 사례 · OpenAI API 시험' : '가상 사례와 고정 평가 응답으로 진행합니다.'
  document.querySelector('#ai-data-notice').hidden = !live
}

async function refreshVerdict() {
  if (verdictBusy) { verdictAgain = true; return }
  if (current?.phase !== 'closed') return
  const target = screen
  verdictBusy = true
  try {
    const result = await api(casePath('/verdict'))
    if (screen === target) target.update(result)
  } catch { if (screen === target) scheduleRestore() }
  finally {
    verdictBusy = false
    if (verdictAgain) {
      verdictAgain = false
      void refreshVerdict()
    }
  }
}

function mergeMessage(item, animate) {
  if (exited) return
  if (unsent?.client_message_id === item?.client_message_id && item?.author_side === current?.my_side) {
    unsent = undefined
    screen?.showDraft?.()
  }
  if (!Number.isInteger(item?.seq) || records.has(item.seq)) return
  records.set(item.seq, item)
  refreshRecords(animate ? item.seq : null)
}

function apply(next) {
  if (exited) return
  if (current && next.last_event_id < current.last_event_id) return
  const old = current?.phase
  current = next
  if (!screen || old !== next.phase) showEvaluationMode(next.evaluation_mode)
  if (!screen || old !== next.phase) {
    unsent = screen?.draft?.() ?? unsent
    screen?.destroy?.()
    if (next.phase === 'preparing') screen = showPreparation(root, next, async (tail, method, body) => {
      const result = await api(casePath(tail), method, body)
      if (result.case_id) apply(result)
      return result
    })
    else if (next.phase === 'live') screen = showDebate(root, next, async body => {
      mergeMessage(await api(casePath('/messages'), 'POST', body), true)
    })
    else screen = showVerdict(root, next, unsent,
      async input => {
        await api(casePath('/verdict/retry'), 'POST', input)
        await refreshVerdict()
      },
      source => api(casePath('/verdict/sources/' + encodeURIComponent(source))), refreshVerdict)
    refreshRecords()
  } else if (next.phase === 'closed') screen.syncServerTime(next.server_now)
  else screen.update(next)
  if (next.phase === 'closed') void refreshVerdict()
}

function handleEvent(event) {
  if (event.type === 'resync_required') { scheduleRestore(); return }
  const id = Number(event.lastEventId)
  if (!Number.isSafeInteger(id) || id <= cursor || !current) return
  cursor = id
  const data = JSON.parse(event.data)
  if (event.type === 'message.accepted') mergeMessage(data, true)
  if (id < current.last_event_id) return
  let next = { ...current, last_event_id: id, server_now: data.server_now ?? current.server_now }
  switch (event.type) {
    case 'preparation.updated':
      next = { ...next, preparation: data.preparation, b_joined: data.b_joined }
      break
    case 'debate.started':
      next = { ...next, phase: 'live', started_at: data.started_at, deadline_at: data.deadline_at }
      break
    case 'debate.closed':
      next = { ...next, phase: 'closed', last_message_seq: data.last_message_seq }
      break
    case 'message.accepted':
      next.last_message_seq = Math.max(next.last_message_seq, data.seq)
      break
    case 'judgment.provisional':
      if (next.phase === 'live' && data.evaluated_through_seq > (next.provisional?.evaluated_through_seq ?? 0)) next.provisional = data
      break
  }
  apply(next)
}

function subscribe() {
  if (exited) return
  const handle = new EventSource(casePath('/events?after=' + cursor))
  stream = handle
  for (const type of subscriptionTypes) handle.addEventListener(type, handleEvent)
  handle.addEventListener('session.revoked', () => {
    if (!logout.disabled) finishLogout()
  })
  handle.onopen = () => screen?.connection?.('')
  handle.onerror = () => { if (stream === handle) scheduleRestore() }
}

function scheduleRestore() {
  if (exited) return
  stream?.close()
  stream = null
  screen?.connection?.('연결을 다시 시도하고 있어요.')
  if (!recovery) recovery = setTimeout(() => {
    recovery = null
    void restore()
  }, 800)
}

function clearCase() {
  stream?.close()
  stream = null
  clearTimeout(recovery)
  recovery = null
  screen?.destroy?.()
  screen = undefined
  current = undefined
  unsent = undefined
  createDraft = undefined
  cursor = 0
  records.clear()
}

function finishLogout() {
  if (exited) return
  exited = true
  clearCase()
  caseId = null
  root.replaceChildren()
  location.replace('/?signed_out=1')
}

async function restore() {
  if (restoring || !caseId) return
  restoring = true
  try {
    const next = await api(casePath())
    const rebuilt = new Map()
    if (next.last_message_seq) {
      let after = 0
      do {
        const page = await api(casePath('/messages?after_seq=' + after + '&through_seq=' + next.last_message_seq))
        for (const item of page.items) rebuilt.set(item.seq, item)
        after = page.next_after_seq
      } while (after !== null)
    }
    if (exited) return
    records.clear()
    for (const [seq, item] of rebuilt) records.set(seq, item)
    const draft = screen?.draft?.() ?? unsent
    if (draft?.client_message_id && [...rebuilt.values()].some(item =>
      item.author_side === next.my_side && item.client_message_id === draft.client_message_id)) {
      unsent = undefined
      screen?.forgetSentDraft?.(draft.client_message_id)
      screen?.showDraft?.()
    }
    apply(next)
    refreshRecords()
    cursor = next.last_event_id
    stream?.close()
    subscribe()
  } catch (error) {
    if (exited) return
    if (error.code === 'SESSION_REQUIRED') finishLogout()
    else if (error.code === 'NOT_FOUND') {
      clearCase()
      showHome()
    } else {
      if (!screen) root.textContent = '연결을 다시 시도하고 있어요.'
      scheduleRestore()
    }
  } finally {
    restoring = false
  }
}

async function enter(data) {
  if (exited) return
  const target = new URL(location.href)
  caseId = data.case_id
  target.searchParams.set('case', caseId)
  history.replaceState(null, '', target)
  apply(data)
  cursor = data.last_event_id
  if (data.last_message_seq) await restore()
  else subscribe()
}

function showHome() {
  showEvaluationMode()
  showEntry(root, caseId,
    async form => {
      const title = form.get('title').trim()
      if (createDraft?.title !== title) createDraft = { title, create_id: crypto.randomUUID() }
      await enter(await api(prefix, 'POST', createDraft))
      createDraft = undefined
    },
    async form => {
      const id = form.get('case').trim()
      const code = form.get('code').trim()
      await enter(await api(prefix + '/' + encodeURIComponent(id) + '/join', 'POST', { invite_code: code }))
    })
}

logout.addEventListener('click', async () => {
  if (!window.confirm('로그아웃하면 이 게스트 세션에서 열었던 사건에 다시 접근할 수 없어요. 로그아웃할까요?')) return
  logout.disabled = true
  logoutError.hidden = true
  try {
    await api('/api/v1/session/logout', 'POST', {})
    finishLogout()
  } catch (error) {
    logoutError.textContent = error.message
    logoutError.hidden = false
    logout.disabled = false
  }
})

window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload()
})

if (params.get('signed_out') === '1') {
  root.innerHTML = '<section class="panel"><h1>로그아웃했어요</h1><p><a href="/">새로 시작</a></p></section>'
} else {
  logout.hidden = false
  if (caseId) void restore()
  else showHome()
}
