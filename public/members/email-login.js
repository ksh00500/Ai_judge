import { action, api, el, link } from '../preparation/public-kit.js'

const pages = {
  password: { title: '로그인', submit: '이메일로 로그인', portrait: 'justice' },
  login: { title: '인증번호 로그인', submit: '인증번호로 로그인', portrait: 'justice' },
  signup: { title: '회원가입', submit: '가입하고 시작하기', portrait: 'gamer' },
  reset: { title: '비밀번호 찾기', submit: '비밀번호 변경 후 로그인', portrait: 'detective' },
  link: { title: '이메일 로그인 연결', submit: '이메일 연결하기', portrait: 'justice' }
}

function button(label, style, onClick) {
  const node = action(label, onClick)
  node.className = 'auth-' + style
  return node
}

function entry(label, type, autocomplete) {
  const field = el('div', 'auth-field')
  const caption = el('label', '', label)
  const row = el('div', 'auth-row')
  const input = el('input')
  input.id = 'auth-' + autocomplete
  input.type = type
  input.autocomplete = autocomplete
  input.required = true
  input.autocapitalize = 'none'
  input.spellcheck = false
  input.addEventListener('input', () => input.setCustomValidity(''))
  caption.htmlFor = input.id
  row.append(input)
  field.append(caption, row)
  return { field, row, input }
}

function passwordEntry(mode) {
  const current = mode === 'password'
  const password = entry(mode === 'reset' ? '새 비밀번호' : '비밀번호', 'password',
    current ? 'current-password' : 'new-password')
  const show = button('보기', 'show', () => {
    const visible = password.input.type === 'text'
    password.input.type = visible ? 'password' : 'text'
    show.textContent = visible ? '보기' : '숨기기'
    show.setAttribute('aria-label', visible ? '비밀번호 표시' : '비밀번호 숨기기')
  })
  show.setAttribute('aria-label', '비밀번호 표시')
  password.row.append(show)
  if (!current) {
    const hint = el('small', 'auth-hint', '15~128자로 입력하세요. 공백도 사용할 수 있어요.')
    hint.id = 'auth-rule'
    password.input.setAttribute('aria-describedby', hint.id)
    password.field.append(hint)
  }
  return password
}

function valid(input, ok, message) {
  input.setCustomValidity(ok ? '' : message)
  return input.reportValidity()
}

function googleButton(redirect) {
  const google = button('Google로 계속하기', 'google', redirect)
  const mark = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  mark.setAttribute('aria-hidden', 'true')
  mark.setAttribute('viewBox', '0 0 18 18')
  const segments = [
    ['#4285F4', 'M17.64 9.205c0-.638-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.258h2.91c1.703-1.567 2.682-3.875 2.682-6.614Z'],
    ['#34A853', 'M9 18c2.43 0 4.467-.806 5.956-2.18l-2.909-2.259c-.806.54-1.837.86-3.047.86-2.344 0-4.329-1.584-5.036-3.711H.957v2.332A9 9 0 0 0 9 18Z'],
    ['#FBBC05', 'M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.594.102-1.17.282-1.71V4.958H.957a9.01 9.01 0 0 0 0 8.084l3.007-2.332Z'],
    ['#EA4335', 'M9 3.579c1.321 0 2.508.454 3.44 1.346l2.58-2.581A8.646 8.646 0 0 0 9 0 9 9 0 0 0 .957 4.958L3.964 7.29C4.67 5.163 6.656 3.579 9 3.579Z']
  ]
  for (const [color, shape] of segments) {
    const path = document.createElementNS(mark.namespaceURI, 'path')
    path.setAttribute('fill', color)
    path.setAttribute('d', shape)
    mark.append(path)
  }
  google.prepend(mark)
  return google
}

// Keep credentials and the resend timer scoped to a single dialog. No hidden
// second form, URL state or web storage is used to move between login methods.
export function openEmailLogin({ google, complete, linkAccount }) {
  if (document.querySelector('.auth-sheet[open]')) return
  const opener = document.activeElement
  const modal = el('dialog', 'auth-sheet')
  const head = el('header', 'auth-title')
  const title = el('h2')
  title.id = 'auth-title'
  title.tabIndex = -1
  modal.setAttribute('aria-labelledby', title.id)
  const portrait = el('img')
  portrait.alt = ''
  const close = button('×', 'close', () => modal.close())
  close.setAttribute('aria-label', '닫기')
  const wordmark = el('span', 'auth-wordmark', 'JUDGE')
  wordmark.append(el('b', '', 'FIGHT'))
  head.append(wordmark, title, portrait, close)
  const form = el('form', 'auth-form')
  form.method = 'post'
  modal.append(head, form)
  let busy = false
  let countdown
  const cooldowns = new Map()
  const identity = linkAccount ? { expected_account_id: linkAccount.id } : {}

  function show(mode, address = '') {
    clearInterval(countdown)
    const page = pages[mode]
    const byPassword = mode === 'password'
    const newPassword = mode !== 'login' && !byPassword
    title.textContent = page.title
    portrait.src = new URL('../intro/media/' + page.portrait + '.webp', import.meta.url).href
    const back = button('로그인으로 돌아가기', 'back', () => show('password', email.input.value))
    const panel = el('fieldset')
    form.replaceChildren(panel)
    const message = el('p', 'auth-error')
    message.setAttribute('role', 'alert')
    const email = entry('이메일', 'email', mode === 'link' ? 'email' : 'username')
    email.input.value = address
    email.input.maxLength = 254
    email.input.placeholder = 'name@example.com'
    email.input.inputMode = 'email'
    const status = el('small', 'auth-hint')
    status.setAttribute('role', 'status')
    const code = entry('인증번호', 'text', 'one-time-code')
    const password = passwordEntry(mode)
    const nickname = entry('닉네임', 'text', 'nickname')
    const submit = el('button', 'auth-submit', page.submit)
    submit.type = 'submit'
    const change = target => () => show(target, email.input.value)
    function lock(value) {
      busy = panel.disabled = close.disabled = value
      form.setAttribute('aria-busy', String(value))
    }
    const send = button('인증번호 받기', 'send', async () => {
      if (busy || send.disabled || !email.input.reportValidity()) return
      lock(true)
      message.textContent = status.textContent = ''
      send.textContent = '전송 중…'
      try {
        await api('/auth/email/request', 'POST', { purpose: mode, email: email.input.value.trim(), ...identity })
        cooldowns.set(key(), Date.now() + 60_000)
        code.input.value = ''
        status.textContent = '메일에 적힌 6자리를 10분 안에 입력하세요. 메일이 없으면 스팸함도 확인해 보세요.'
      } catch (failure) {
        message.textContent = failure.message
      } finally {
        lock(false)
        updateSend()
      }
      if (status.textContent) code.input.focus()
    })
    const key = () => mode + ':' + email.input.value.trim().toLowerCase()
    function updateSend() {
      if (busy) return
      const until = cooldowns.get(key())
      const left = Math.ceil((until - Date.now()) / 1000)
      send.disabled = left > 0
      send.textContent = left > 0 ? left + '초 후 재발송' : until ? '다시 받기' : '인증번호 받기'
    }

    if (byPassword) {
      panel.append(googleButton(google), el('span', 'auth-or', '또는'))
    } else if (linkAccount) {
      panel.append(el('p', 'auth-copy', linkAccount.nickname + '님의 참여권과 기록을 그대로 쓸 수 있어요. 아직 가입하지 않은 이메일을 연결하세요.'))
    } else {
      panel.append(back)
    }
    if (mode === 'signup') {
      panel.append(el('p', 'auth-copy', '이미 Google로 이용 중인가요? 기존 참여권을 쓰려면 Google 로그인 후 내 정보에서 이메일을 연결하세요. 새로 가입하면 별도 계정이 생겨요.'))
    }
    panel.append(email.field)
    if (!byPassword) {
      code.row.append(send)
      email.input.addEventListener('input', () => {
        status.textContent = message.textContent = code.input.value = ''
        updateSend()
      })
      code.input.inputMode = 'numeric'
      code.input.pattern = '[0-9]{6}'
      code.input.placeholder = '숫자 6자리'
      code.input.addEventListener('input', () => {
        code.input.value = code.input.value.replace(/[^0-9]/g, '').slice(0, 6)
      })
      code.field.append(status)
      panel.append(code.field)
      updateSend()
      countdown = setInterval(updateSend, 1000)
    }
    if (mode === 'signup') {
      nickname.input.placeholder = '한글, 영문, 숫자 등 16자 이내'
      panel.append(nickname.field)
    }
    if (mode !== 'login') panel.append(password.field)
    if (mode === 'signup' || linkAccount) {
      const note = el('p', 'auth-hint')
      const policy = link('개인정보 처리방침', '/privacy.html', 'auth-policy')
      policy.target = '_blank'
      policy.rel = 'noopener noreferrer'
      note.append('인증 메일을 보내기 전에 ', policy, '을 확인해 주세요.')
      panel.append(note)
    }
    panel.append(message, submit)
    if (byPassword) {
      const tools = el('div', 'auth-options')
      tools.append(button('인증번호로 로그인', 'text', change('login')), button('비밀번호 찾기', 'text', change('reset')))
      const signup = el('div', 'auth-signup', '처음 오셨나요?')
      signup.append(button('회원가입', 'text', change('signup')))
      panel.append(tools, signup)
    }

    form.onsubmit = async event => {
      event.preventDefault()
      if (busy) return
      const data = { email: email.input.value.trim(), ...identity }
      if (!byPassword) {
        data.purpose = mode
        data.code = code.input.value
      }
      if (mode === 'signup') {
        data.nickname = nickname.input.value.trim().normalize('NFC')
        if (!valid(nickname.input, /^[\p{L}\p{N} _-]{1,16}$/u.test(data.nickname) && /[\p{L}\p{N}]/u.test(data.nickname),
          '글자, 숫자, 공백, 밑줄, 하이픈을 16자 이내로 입력하세요.')) return
      }
      if (mode !== 'login') data.password = password.input.value
      if (newPassword) {
        const length = Array.from(data.password).length
        if (!valid(password.input, length >= 15 && length <= 128 && Boolean(data.password.trim()),
          '비밀번호를 15~128자로 입력하세요.')) return
      }
      message.textContent = ''
      submit.textContent = '확인 중…'
      lock(true)
      try {
        await api('/auth/email/' + (byPassword ? 'login' : 'verify'), 'POST', data)
      } catch (failure) {
        message.textContent = failure.message
        submit.textContent = page.submit
        lock(false)
        if (failure.code === 'EMAIL_CODE_INVALID') code.input.select()
        else if (failure.code === 'EMAIL_LOGIN_FAILED') password.input.select()
        else message.scrollIntoView({ block: 'nearest' })
        return
      }
      modal.close()
      complete()
    }
    if (modal.open) {
      modal.scrollTop = 0
      title.focus({ preventScroll: true })
    }
  }

  show(linkAccount ? 'link' : 'password')
  modal.addEventListener('cancel', event => { if (busy) event.preventDefault() })
  modal.addEventListener('close', () => {
    clearInterval(countdown)
    cooldowns.clear()
    form.reset()
    modal.remove()
    if (opener?.isConnected) opener.focus({ preventScroll: true })
    else (document.querySelector('.record-dialog[open] > button') || document.querySelector('.member-profile button'))?.focus({ preventScroll: true })
  }, { once: true })
  document.body.append(modal)
  modal.showModal()
  title.focus({ preventScroll: true })
}
