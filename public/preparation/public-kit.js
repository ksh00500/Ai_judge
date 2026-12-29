export const judgeNames = { standard: '기본 판사', gamer: '방구석 게이머 판사', detective: '탐정 판사' }
export const judgeAssets = { standard: 'justice', gamer: 'gamer', detective: 'detective' }

export function el(tag, css = '', text) {
  const element = document.createElement(tag)
  if (css) element.className = css
  if (text !== undefined && text !== null) element.textContent = text
  return element
}

export function action(label, callback, secondary = false) {
  const button = el('button', 'button' + (secondary ? ' secondary' : ''), label)
  button.type = 'button'
  button.addEventListener('click', callback)
  return button
}

export function link(label, href, css = 'button secondary') {
  const anchor = el('a', css, label)
  anchor.href = href
  return anchor
}

export function field(label, { area = false, value = '', max, required = false } = {}) {
  const labelNode = el('label', 'field', label)
  const input = el(area ? 'textarea' : 'input', 'fill')
  if (area) input.rows = 3
  if (max) input.maxLength = max
  input.value = value
  input.required = required
  input.autocomplete = 'off'
  labelNode.append(input)
  return { label: labelNode, input }
}

export function heading(parent, title, status, text, centered = true) {
  const header = el('header', 'title-row' + (centered ? ' arena-title centered-title' : ''))
  const body = el('div')
  if (status) body.append(el('p', 'status', status))
  body.append(el('h1', '', title))
  if (text) body.append(el('p', 'subtitle', text))
  header.append(body)
  parent.append(header)
}

export function judgeImage(style, css = '') {
  const image = el('img', css)
  image.src = new URL('../intro/media/' + (judgeAssets[style] ?? judgeAssets.standard) + '.webp', import.meta.url).href
  image.decoding = 'async'
  image.alt = ''
  image.width = 1024
  image.height = 1536
  return image
}

export function errorNote() {
  const note = el('p', 'error-note')
  note.setAttribute('role', 'alert')
  return note
}

export async function api(path, method = 'GET', data, token) {
  const headers = {}
  if (method !== 'GET') headers['Content-Type'] = 'application/json'
  if (token) headers.Authorization = 'Bearer ' + token
  let response
  try {
    response = await fetch('/api/v2' + path, { method, headers, cache: 'no-store',
      body: method !== 'GET' ? JSON.stringify(data ?? {}) : undefined })
  } catch {
    throw new Error('연결이 끊겼어요. 잠시 뒤 다시 시도해 주세요.')
  }
  const body = response.status === 204 ? null : await response.json()
  if (!response.ok) throw Object.assign(new Error(body.title ?? '요청을 완료하지 못했어요.'), {
    code: body.code, status: response.status
  })
  return body
}

export function dialog(title, body, opener = document.activeElement) {
  const modal = el('dialog', 'record-dialog')
  modal.setAttribute('aria-label', title)
  const close = action('닫기', () => modal.close(), true)
  modal.append(el('h2', '', title), body, close)
  modal.addEventListener('close', () => {
    modal.remove()
    if (opener?.isConnected) opener.focus()
  }, { once: true })
  document.body.append(modal)
  modal.showModal()
  close.focus()
}

export function timeDisplay(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

export function impact(parent, label, { kind, side } = {}) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const node = el('div', 'impact-cue')
  if (kind) node.dataset.kind = kind
  if (side) node.dataset.side = side
  node.setAttribute('aria-hidden', 'true')
  node.append(el('div', 'impact-rays'), el('strong', 'impact-word', label))
  node.addEventListener('animationend', event => { if (event.target === node) node.remove() })
  node.addEventListener('animationcancel', event => { if (event.target === node) node.remove() })
  parent.append(node)
}
