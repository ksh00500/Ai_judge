import { action, api, dialog, el, errorNote, field, link } from '../preparation/public-kit.js'
import { showLobby } from './lobby.js'
import { openEmailLogin } from './email-login.js'

const pendingKey = 'judgefight:login'
const closedKey = 'judgefight:withdrawn'
const privacyLink = () => link('개인정보 처리방침', '/privacy.html', 'member-privacy')
const historyNames = { free: '무료 참여', extra: '추가 참여', coupon: '쿠폰 지급', adjust: '관리자 정정', refund: '참여권 복구' }
const dateFormat = new Intl.DateTimeFormat('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit',
  minute: '2-digit', timeZone: 'Asia/Seoul', hourCycle: 'h23' })

export const kst = value => dateFormat.format(new Date(value))
export const balance = account => '무료 ' + account.free + '/3 · 추가 ' + account.extra + '장'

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
    if (item?.expires > Date.now() && typeof item.back === 'string' && item.back.startsWith('/')) {
      const back = new URL(item.back, location.origin)
      if (back.origin === location.origin && (back.href === location.href || location.href === location.origin + '/')) return item
    }
  } catch {}
  return {}
}

function savePending(item) {
  try {
    sessionStorage.setItem(pendingKey, JSON.stringify(item))
    return true
  } catch { return false }
}

export async function mountMember(header, banner) {
  document.title = 'Judgefight · 친구와 AI 공방'
  const brand = header.querySelector('.wordmark')
  brand.setAttribute('aria-label', 'Judgefight 홈')
  brand.querySelector('span').replaceChildren('JUDGE', el('strong', '', 'FIGHT'))
  document.querySelector('.site-footer span').textContent = 'Judgefight'
  document.querySelector('.site-footer').append(privacyLink())
  const nav = header.querySelector('nav')
  const profile = el('div', 'member-profile')
  nav.after(profile)
  const failure = new URLSearchParams(location.search).get('auth')
  const state = { account: null, emailAuth: false, pending: readPending(), login, coupon, canPlay, refresh,
    lobby: options => showLobby(state, options), enterRoom: () => {
      document.body.classList.remove('in-lobby')
      state.onChange = null
    } }

  function login(intent = {}) {
    const back = location.pathname + location.search + location.hash
    // Only save game state on an actual departure. Dismissing the login sheet
    // must not queue an invitation or a seat for a later, unrelated login.
    function remember() {
      if (!savePending({ intent, back, expires: Date.now() + 10 * 60_000 })) {
        banner.textContent = '이 브라우저에서는 로그인 뒤 공방을 다시 선택해 주세요.'
      }
    }
    function google() {
      remember()
      location.assign('/api/v2/auth/google')
    }
    if (!state.emailAuth) return google()
    openEmailLogin({ google, complete() {
      remember()
      location.reload()
    } })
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
    const { account, email_auth } = await api('/account')
    if (version !== refreshVersion) return
    if (initialized && (state.account?.id !== account?.id || state.account?.admin !== account?.admin)) {
      location.reload()
      return
    }
    initialized = true
    const enabled = email_auth === true
    if (state.emailAuth === enabled && JSON.stringify(state.account) === JSON.stringify(account) && profile.childElementCount) return
    state.emailAuth = enabled
    state.account = account
    if (!account) {
      const signIn = action(enabled ? '로그인' : 'Google 로그인', () => login())
      if (enabled) signIn.setAttribute('aria-haspopup', 'dialog')
      profile.replaceChildren(signIn)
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

  function withdrawal(account) {
    const section = el('details', 'member-withdraw')
    section.append(el('summary', '', '회원 탈퇴'))
    if (account.admin) {
      section.append(el('p', '', '운영자는 다른 계정에 관리 권한을 넘기고 본인 권한을 해제한 뒤 탈퇴할 수 있어요.'), privacyLink())
      return section
    }
    const confirmation = field('확인을 위해 ‘탈퇴’를 입력해 주세요.', { required: true })
    const warning = errorNote()
    const submit = action('탈퇴 확정', async () => {
      if (submit.disabled || confirmation.input.value !== '탈퇴') return
      submit.disabled = confirmation.input.readOnly = true
      warning.textContent = ''
      try {
        await api('/account/withdraw', 'POST', { confirm: confirmation.input.value, expected_account_id: account.id })
        refreshVersion++
        state.account = null
        state.pending = {}
        try {
          sessionStorage.removeItem(pendingKey)
          for (const key of Object.keys(sessionStorage)) {
            if (key.startsWith('ai-judge:')) sessionStorage.removeItem(key)
          }
          sessionStorage.setItem(closedKey, '1')
        } catch {}
        location.replace('/')
      } catch (failure) {
        warning.textContent = ({
          ACCOUNT_BUSY: '대기 중인 방에서 나가거나 공방과 판결이 끝난 뒤 다시 시도해 주세요.',
          STATE_CONFLICT: '로그인한 계정이 바뀌었어요. 새로고침하고 계정을 확인해 주세요.',
          ACTION_FORBIDDEN: '관리 권한을 다른 계정에 넘기고 본인 권한을 해제한 뒤 탈퇴해 주세요.'
        })[failure.code] || failure.message
        confirmation.input.readOnly = false
        confirmation.input.value = ''
        confirmation.input.focus()
      }
    })
    submit.classList.add('member-delete')
    submit.disabled = true
    confirmation.input.addEventListener('input', () => { submit.disabled = confirmation.input.value !== '탈퇴' })
    section.append(el('p', '', account.nickname + ' 계정과 참여권 내역이 삭제되고 모든 기기에서 로그아웃돼요. 남은 참여권은 복구할 수 없어요.'),
      el('p', '', '탈퇴 후 바로 다시 가입할 수 있어요. 남은 참여권은 사라지고, 받은 쿠폰은 다시 등록할 수 없어요.'),
      el('p', '', '공방 기록은 보관 기간에 따라 따로 정리돼요. 공개한 판결을 내리려면 탈퇴 전에 공개를 철회해 주세요.'),
      privacyLink(), confirmation.label, warning, submit)
    return section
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
        history.replaceState(null, '', '/')
        location.reload()
      } catch (failure) { error.textContent = failure.message }
    }, true)
    openLedger = el('div')
    openLedger.append(ledger(state.account))
    body.append(nickname.label, el('p', '', '글자, 숫자, 공백, 밑줄, 하이픈을 16자까지 쓸 수 있어요.'), save, saved, error)
    if (state.emailAuth && !state.account.admin) {
      const status = el('div', 'member-email-status')
      status.setAttribute('role', 'status')
      const showConnected = () => status.replaceChildren(el('strong', '', '이메일 로그인 연결됨'))
      if (state.account.email_linked) showConnected()
      else {
        const connect = action('이메일 로그인 연결', () => {
          openEmailLogin({ linkAccount: state.account, complete() {
            showConnected()
            void refresh().catch(() => { error.textContent = '내 정보를 다시 열어 연결 상태를 확인해 주세요.' })
          } })
        }, true)
        connect.setAttribute('aria-haspopup', 'dialog')
        status.append(connect)
      }
      body.append(status)
    }
    body.append(openLedger, signout, withdrawal(state.account))
    dialog('내 정보', body)
    body.closest('dialog').addEventListener('close', () => { openLedger = null }, { once: true })
    void refresh().catch(() => { error.textContent = '최근 이용 내역을 가져오지 못했어요. 잠시 뒤 다시 열어 주세요.' })
  }

  function coupon() {
    if (!state.account) return login({ coupon: true })
    const expectedAccountId = state.account.id
    const form = el('form', 'member-coupon')
    const code = field('쿠폰 코드', { required: true, max: 32 })
    code.input.autocapitalize = 'characters'
    code.input.spellcheck = false
    const error = errorNote()
    const submit = el('button', 'button coupon-submit', '등록하기')
    submit.type = 'submit'
    code.input.addEventListener('input', () => { error.textContent = '' })
    form.append(code.label, error, submit)
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (submit.disabled) return
      const value = code.input.value.trim().toUpperCase()
      if (!value) {
        error.textContent = '쿠폰 코드를 입력해 주세요.'
        return code.input.focus()
      }
      submit.disabled = code.input.readOnly = true
      submit.textContent = '등록 중…'
      error.textContent = ''
      try {
        const result = await api('/coupons/redeem', 'POST', { code: value, expected_account_id: expectedAccountId })
        refreshVersion++
        Object.assign(state.account, result.wallet)
        profile.querySelector('.member-name').title = '내 정보 · ' + balance(state.account)
        state.onChange?.()
        const success = el('div', 'member-success')
        success.setAttribute('role', 'status')
        success.append(el('span', '', result.name), el('strong', '', '추가 참여권 ' + result.tickets + '장 지급 완료'),
          el('p', '', balance(state.account)))
        form.replaceChildren(success)
        const next = location.hash.startsWith('#invite=')
          ? action('초대받은 방으로', () => location.reload())
          : action('확인', () => modal.close())
        form.append(next)
        if (modal.open) next.focus()
      } catch (failure) {
        error.textContent = failure.code === 'STATE_CONFLICT'
          ? '로그인 계정이 바뀌었어요. 새로고침 후 계정을 확인해 주세요.' : failure.message
        submit.disabled = code.input.readOnly = false
        submit.textContent = '등록하기'
        code.input.select()
      }
    })
    dialog('쿠폰 등록', form)
    const modal = form.closest('dialog')
    modal.classList.add('coupon-sheet')
    const close = modal.querySelector(':scope > button')
    close.setAttribute('aria-label', '닫기')
    close.textContent = '×'
    code.input.focus()
  }

  await refresh()
  try {
    if (!state.account && sessionStorage.getItem(closedKey) === '1') {
      const notice = el('p', 'member-farewell', '회원 탈퇴가 완료됐어요. 모든 기기에서 로그아웃됐습니다.')
      notice.setAttribute('role', 'status')
      banner.before(notice)
    }
    sessionStorage.removeItem(closedKey)
  } catch {}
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
  if (!state.account || failure) state.pending = {}
  if (failure) {
    banner.textContent = failure === 'cancelled' ? '로그인을 취소했어요.' : 'Google 로그인에 실패했어요. 다시 시도해 주세요.'
    history.replaceState(null, '', '/')
  } else if (state.account && state.pending.back) {
    const back = new URL(state.pending.back, location.origin)
    if (back.origin === location.origin && back.href !== location.href && location.href === location.origin + '/') {
      // A fragment-only change does not reload the page. Restore that draft in place.
      if (back.pathname === '/' && !back.search) history.replaceState(null, '', back.href)
      else {
        savePending(state.pending)
        state.redirecting = true
        location.replace(back.href)
      }
    }
    if (!state.redirecting && state.pending.intent?.coupon) coupon()
  }
  return state
}
