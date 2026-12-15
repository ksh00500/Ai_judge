import { action, api, dialog, el, errorNote, field, link } from '../preparation/public-kit.js'
import { showLobby } from './lobby.js'

const pendingKey = 'judgefight:login'
const historyNames = { free: '무료 참여', extra: '추가 참여', coupon: '쿠폰 지급', adjust: '관리자 정정', refund: '참여권 복구' }
const dateFormat = new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit',
  minute: '2-digit', timeZone: 'Asia/Seoul', hourCycle: 'h23' })

export const kst = value => dateFormat.format(new Date(value))
export const balance = account => '오늘 무료 ' + account.free + '회 · 추가 ' + account.extra + '장'

export function ledger(wallet) {
  const records = el('section', 'member-ledger')
  records.append(el('h3', '', '참여권 내역'), el('p', '', balance(wallet)))
  if (!wallet.history.length) records.append(el('p', '', '아직 사용하거나 받은 참여권이 없어요.'))
  for (const entry of wallet.history) {
    const line = el('div', 'ledger-entry')
    const amount = entry.amount > 0 ? '+' + entry.amount : String(entry.amount)
    line.append(el('small', '', kst(entry.at)), el('span', '', entry.name || historyNames[entry.kind]),
      el('strong', '', amount + (entry.daily ? '회' : '장')))
    records.append(line)
  }
  return records
}

function readPending() {
  try {
    const raw = sessionStorage.getItem(pendingKey)
    sessionStorage.removeItem(pendingKey)
    const item = JSON.parse(raw)
    if (item?.expires > Date.now()) return item
  } catch {}
  return {}
}

export async function mountMember(header, banner) {
  const stylesheet = el('link')
  stylesheet.rel = 'stylesheet'
  stylesheet.href = '/design/members.css'
  document.head.append(stylesheet)
  document.title = 'Judgefight · 친구와 AI 공방'
  const brand = header.querySelector('.wordmark')
  brand.setAttribute('aria-label', 'Judgefight 홈')
  brand.querySelector('span').replaceChildren('JUDGE', el('strong', '', 'FIGHT'))
  document.querySelector('.site-footer span').textContent = 'Judgefight'
  const nav = header.querySelector('nav')
  const profile = el('div', 'member-profile')
  nav.after(profile)
  const failure = new URLSearchParams(location.search).get('auth')
  const state = { account: null, pending: readPending(), login, coupon, canPlay, refresh,
    lobby: options => showLobby(state, options), enterRoom: () => {
      document.body.classList.remove('in-lobby')
      state.onChange = null
    } }

  function login(intent = {}) {
    try {
      sessionStorage.setItem(pendingKey, JSON.stringify({ intent, back: location.pathname + location.search + location.hash,
        expires: Date.now() + 10 * 60_000 }))
    } catch {
      banner.textContent = '이 브라우저에서는 로그인 뒤 공방을 다시 선택해 주세요.'
    }
    location.assign('/api/v2/auth/google')
  }

  function canPlay(intent) {
    if (!state.account) {
      login(intent)
      return false
    }
    if (state.account.active_case_id) {
      location.assign('/?case=' + encodeURIComponent(state.account.active_case_id))
      return false
    }
    if (state.account.free + state.account.extra <= 0) {
      coupon()
      return false
    }
    return true
  }

  let refreshVersion = 0
  let initialized = false
  let openLedger
  async function refresh() {
    const version = ++refreshVersion
    const { account } = await api('/account')
    if (version !== refreshVersion) return
    if (initialized && (state.account?.id !== account?.id || state.account?.admin !== account?.admin)) {
      location.reload()
      return
    }
    initialized = true
    if (JSON.stringify(state.account) === JSON.stringify(account) && profile.childElementCount) return
    state.account = account
    if (!account) {
      profile.replaceChildren(action('Google 로그인', () => login()))
    } else {
      const info = profile.querySelector('.member-name') || action(account.nickname, showAccount, true)
      info.classList.add('member-name')
      info.textContent = account.nickname
      info.title = '내 정보 · ' + balance(account)
      info.setAttribute('aria-label', '내 정보 · ' + account.nickname)
      if (!info.isConnected) {
        if (account.admin) profile.append(link('관리자', '/admin', 'member-admin-link'))
        profile.append(info)
      }
      if (openLedger?.isConnected) openLedger.replaceChildren(ledger(account))
    }
    state.onChange?.()
  }

  function showAccount() {
    const body = el('div')
    const nickname = field('닉네임', { value: state.account.nickname, max: 16, required: true })
    const error = errorNote()
    const saved = el('p', 'member-success')
    saved.setAttribute('role', 'status')
    const save = action('닉네임 저장', async () => {
      if (!nickname.input.reportValidity()) return
      save.disabled = true
      saved.textContent = error.textContent = ''
      try {
        await api('/account', 'PATCH', { nickname: nickname.input.value.trim() })
        await refresh()
        saved.textContent = '닉네임을 저장했어요.'
      } catch (failure) { error.textContent = failure.message }
      finally { save.disabled = false }
    })
    const signout = action('로그아웃', async () => {
      try {
        await api('/auth/logout', 'POST', {})
        location.replace('/')
      } catch (failure) { error.textContent = failure.message }
    }, true)
    openLedger = el('div')
    openLedger.append(ledger(state.account))
    body.append(nickname.label, el('p', '', '글자, 숫자, 공백, 밑줄, 하이픈을 16자까지 쓸 수 있어요.'),
      save, saved, error, openLedger, signout)
    dialog('내 정보', body)
    body.closest('dialog').addEventListener('close', () => { openLedger = null }, { once: true })
    void refresh().catch(() => { error.textContent = '최근 이용 내역을 가져오지 못했어요. 잠시 뒤 다시 열어 주세요.' })
  }

  function coupon() {
    if (!state.account) return login({ coupon: true })
    const form = el('form', 'member-coupon')
    const code = field('쿠폰 코드', { required: true, max: 32 })
    code.input.autocapitalize = 'characters'
    code.input.spellcheck = false
    const notice = el('p', '', '한국 시간 자정에 무료 1회가 다시 생겨요. 추가 참여권은 다음 날에도 남아요.')
    const error = errorNote()
    const review = el('div', 'member-success')
    review.setAttribute('role', 'status')
    const submit = el('button', 'button', '혜택 확인')
    submit.type = 'submit'
    let preview = null
    code.input.addEventListener('input', () => {
      preview = null
      submit.textContent = '혜택 확인'
      error.textContent = review.textContent = ''
    })
    form.append(el('p', '', balance(state.account)), notice, code.label, error, review, submit)
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (submit.disabled) return
      const value = code.input.value.trim().toUpperCase()
      const redeeming = value === preview
      submit.disabled = code.input.readOnly = true
      error.textContent = ''
      try {
        const result = await api('/coupons/' + (redeeming ? 'redeem' : 'preview'), 'POST', { code: value })
        if (redeeming) {
          refreshVersion++
          Object.assign(state.account, result.wallet)
          profile.querySelector('.member-name').title = '내 정보 · ' + balance(state.account)
          state.onChange?.()
          review.replaceChildren(el('strong', '', '추가 참여권 ' + result.tickets + '장 지급 완료'),
            el('p', '', balance(state.account)))
          form.replaceChildren(review)
          if (location.hash.startsWith('#invite=')) form.append(action('초대받은 방으로', () => location.reload()))
        } else {
          preview = value
          review.textContent = result.name + ' · 추가 ' + result.tickets + '장 · ' + kst(result.expires_at) + '까지 등록'
          submit.textContent = '등록하기'
        }
      } catch (failure) { error.textContent = failure.message }
      finally { submit.disabled = code.input.readOnly = false }
    })
    dialog('쿠폰 등록', form)
    code.input.focus()
  }

  await refresh()
  // Use the server's balance at the KST day boundary and after returning from another tab.
  const recheck = () => {
    if (!document.hidden) void refresh().catch(() => {})
  }
  const day = 86_400_000
  const scheduleReset = () => {
    const delay = day - (Date.now() + 9 * 3_600_000) % day
    setTimeout(() => { recheck(); scheduleReset() }, delay + 250)
  }
  scheduleReset()
  document.addEventListener('visibilitychange', recheck)
  window.addEventListener('pageshow', event => { if (event.persisted) recheck() })
  setInterval(() => { if (state.account) recheck() }, 60_000)
  if (failure) {
    banner.textContent = failure === 'cancelled' ? '로그인을 취소했어요.' : 'Google 로그인에 실패했어요. 다시 시도해 주세요.'
    history.replaceState(null, '', '/')
  } else if (state.account && state.pending.back && location.pathname === '/' && !location.search) {
    const back = new URL(state.pending.back, location.origin)
    if (back.origin === location.origin && (back.pathname !== '/' || back.search || back.hash)) {
      state.redirecting = true
      location.replace(back.href)
    } else if (state.pending.intent?.coupon) coupon()
  }
  return state
}
