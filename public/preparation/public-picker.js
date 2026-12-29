import { el, judgeImage } from './public-kit.js'

const shapes = {
  arrow: 'M5 9l7 7 7-7', check: 'M4 12l5 5L20 6',
  judge: 'M4 21h11M7 8l6-6 7 7-6 6zM4 19l7-7M6 7l8-6M14 16l7-7',
  clock: 'M12 7v5l3 2M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18',
  sort: 'M3 5h10M3 11h7M3 17h4M17 4v16m-4-4 4 4 4-4',
  search: 'M10 3a7 7 0 1 1 0 14 7 7 0 0 1 0-14m5 12 6 6',
  close: 'M6 6l12 12M6 18 18 6',
  refresh: 'M20 5v6h-6M20 10a8 8 0 1 0-1 7',
  forward: 'M3 12h17m-7-7 7 7-7 7',
  ticket: 'M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4zM15 5v2m0 4v2m0 4v2'
}
export function icon(key) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  for (const [name, value] of Object.entries({viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none',
    stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': true})) {
    svg.setAttribute(name, value)
  }
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', shapes[key])
  svg.append(path)
  return svg
}

let serial = 0
// Keep focus on the combobox. The options never submit the surrounding room form.
export function picker(label, type, entries, initial = '') {
  const box = el('div', 'court-pick pick-' + type)
  const trigger = el('button', 'pick-trigger')
  trigger.type = 'button'
  const caption = el('span')
  const compact = { gamer: '게이머', oldest: '대기순', standard: '기본 판사', detective: '탐정 판사' }
  trigger.append(icon(type), caption, icon('arrow'))
  const list = el('div', 'pick-list options-' + type)
  list.id = 'court-options-' + ++serial
  list.hidden = true
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', label)
  trigger.setAttribute('role', 'combobox')
  trigger.setAttribute('aria-haspopup', 'listbox')
  trigger.setAttribute('aria-controls', list.id)
  trigger.setAttribute('aria-expanded', 'false')
  box.append(trigger, list)
  const values = entries.map(([value]) => String(value))
  const options = entries.map(([value, text, hint], i) => {
    const option = el('div', 'pick-option')
    option.id = list.id + '-' + i
    option.setAttribute('role', 'option')
    option.setAttribute('aria-label', text)
    const details = el('span', '', text)
    if (hint) details.append(el('small', '', hint))
    if (type === 'judge') option.append(value ? judgeImage(value) : icon(type))
    option.append(details, icon('check'))
    option.addEventListener('mousedown', e => e.preventDefault())
    option.addEventListener('click', () => choose(i))
    list.append(option)
    return option
  })
  let selected
  let cursor
  let listeners
  function set(value) {
    selected = Math.max(0, values.indexOf(String(value)))
    const name = entries[selected][1]
    const short = compact[values[selected]]
    caption.replaceChildren(el('span', short ? 'pick-full' : '', name))
    if (short) caption.append(el('span', 'pick-short', short))
    trigger.setAttribute('aria-label', label + ' · ' + name)
    box.classList.toggle('has-choice', selected > 0)
    options.forEach((el, i) => el.setAttribute('aria-selected', i === selected))
  }
  function choose(i) {
    const changed = i !== selected
    set(values[i])
    close()
    trigger.focus({ preventScroll: true })
    if (changed) {
      box.dispatchEvent(new Event('input', { bubbles: true }))
      box.dispatchEvent(new Event('change', { bubbles: true }))
    }
  }
  function aim(i) {
    cursor = (i + options.length) % options.length
    trigger.setAttribute('aria-activedescendant', options[cursor].id)
    options.forEach((el, index) => el.classList.toggle('aim', index === cursor))
    options[cursor].scrollIntoView({ block: 'nearest' })
  }
  function position() {
    const rect = trigger.getBoundingClientRect()
    if (rect.bottom < 0 || rect.top > innerHeight || !box.isConnected) return close()
    const below = innerHeight - rect.bottom - 16
    const above = rect.top - 16
    const up = below < list.scrollHeight && above > below
    Object.assign(list.style, {
      width: Math.max(rect.width, type === 'judge' ? 242 : type === 'sort' ? 220 : 150) + 'px',
      maxHeight: Math.max(70, up ? above : below) + 'px',
      top: up ? 'auto' : rect.bottom + 6 + 'px', bottom: up ? innerHeight - rect.top + 6 + 'px' : 'auto'
    })
    const left = type === 'sort' ? rect.right - list.offsetWidth : rect.left
    list.style.left = Math.max(10, Math.min(left, innerWidth - list.offsetWidth - 10)) + 'px'
  }
  function close() {
    listeners?.abort()
    list.hidden = true
    trigger.setAttribute('aria-expanded', 'false')
    trigger.removeAttribute('aria-activedescendant')
  }
  function open() {
    const outside = e => { if (!box.contains(e.target)) close() }
    listeners = new AbortController()
    const opts = { signal: listeners.signal, capture: true }
    document.addEventListener('pointerdown', outside, opts)
    document.addEventListener('focusin', outside, opts)
    window.addEventListener('resize', position, opts)
    window.addEventListener('scroll', position, opts)
    trigger.setAttribute('aria-expanded', 'true')
    list.hidden = false
    position()
    aim(selected)
  }
  trigger.addEventListener('click', () => list.hidden ? open() : close())
  trigger.addEventListener('keydown', e => {
    if (e.key === 'Tab') return close()
    if (!['Escape', ' ', 'Enter', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    if (e.key === 'Escape') return close()
    if (list.hidden) open()
    else if (e.key === ' ' || e.key === 'Enter') return choose(cursor)
    else if (e.key.startsWith('Arrow')) aim(cursor + (e.key === 'ArrowDown' ? 1 : -1))
    if (e.key === 'Home' || e.key === 'End') aim(e.key === 'Home' ? 0 : options.length - 1)
  })
  Object.defineProperty(box, 'value', { get: () => values[selected], set })
  set(initial)
  return box
}
