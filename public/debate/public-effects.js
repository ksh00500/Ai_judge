import { el, judgeAssets } from '../preparation/public-kit.js'

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches

// Each flash is attached to the actual moving part, so the beam and chains
// stay aligned during a tilt transition, a resize or a rotation of the phone.
export function playReversal(stage, side) {
  const key = side?.toUpperCase()
  const scale = stage.querySelector('.scale')
  if (!scale || !['A', 'B'].includes(key) || document.hidden || reduced()) return
  const beam = scale.querySelector('.beam')
  const pivot = scale.querySelector('.pivot')
  const tray = scale.querySelector('.tray-' + key.toLowerCase())
  if (!beam || !pivot || !tray) return
  for (const old of scale.querySelectorAll('[data-swing]')) old.remove()
  const pieces = []
  function add(host, name) {
    const part = el('span', 'swing-' + name)
    part.dataset.swing = key
    part.setAttribute('aria-hidden', 'true')
    host.append(part)
    pieces.push(part)
    return part
  }
  add(pivot, 'core')
  add(beam, 'streak')
  const chains = add(tray, 'chains')
  const lines = vector('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none' })
  for (const x of [0, 100]) {
    lines.append(vector('path', { d: 'M50 0L' + x + ' 100', pathLength: 1 }))
  }
  chains.append(lines)
  add(tray, 'landing')
  setTimeout(() => pieces.forEach(part => part.remove()), 960)
}

function vector(name, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  return node
}

// Hand-lettered 판결. The strokes have a fixed shape even when the client
// has no Korean display fonts, and never encode a winner or a score.
const letters = 'M21 39H47 M21 55H47 M27 40V54 M41 40V54 M53 35V60 M53 46H59 M27 61V69H55' +
  ' M65 39H79V53 M84 42H94 M84 50H94 M94 35V55 M69 59H94V64H69V70H95'

function sealArt(style) {
  const svg = vector('svg', { viewBox: '0 0 116 86', fill: 'none', 'aria-hidden': 'true' })
  function path(d, width = 2, fill = 'none') {
    svg.append(vector('path', { d, fill, stroke: 'currentColor', 'stroke-width': width }))
  }
  const ink = 'var(--seal-ink)'
  if (style === 'gamer') {
    path('M4 16H10V10H16V4H100V10H106V16H112V70H106V76H100V82H16V76H10V70H4Z', 4, ink)
    path('M11 21H17V15H23V11H34 M82 11H93V15H99V21H105 M11 64V58 M105 64V58 M24 76H92')
    path('M39 28V18H42V13H74V18H77V28H70L65 23H51L46 28Z', 3)
    path('M45 18H51M48 15V21M66 20H69M70 17H73', 2.6)
  } else if (style === 'detective') {
    path('M5 80V10H45L54 19H111V80Z', 4, ink)
    path('M11 72V27H71M100 27H105V72M13 18H40M27 75H88')
    path('M92 17A10 10 0 1 1 72 17A10 10 0 1 1 92 17Z', 3, ink)
    path('M89 24L98 32', 5)
    path('M76 17Q77 12 82 12')
  } else {
    path('M15 19H37Q58 -9 79 19H101L111 29V67L101 77H72L58 83L44 77H15L5 67V29Z', 4, ink)
    path('M11 67V31L17 25H33 M83 25H99L105 31V67 M27 74H90')
    path('M41 17H75M58 11V28M52 28H64 M45 17L40 24H50ZM71 17L66 24H76Z', 2.4)
    path('M40 25Q45 33 50 25M66 25Q71 33 76 25', 1.4, 'currentColor')
  }
  path(letters, 4.2)
  return svg
}

export function mountVerdictSeal(stage, style, play) {
  const center = stage.querySelector('.score > span')
  if (!center || center.classList.contains('verdict-cameo')) return
  const kind = ['standard', 'gamer', 'detective'].includes(style) ? style : 'standard'
  const name = judgeAssets[kind]
  const picture = el('img', 'cameo-art')
  picture.alt = ''
  picture.decoding = 'async'
  picture.addEventListener('error', () => {
    picture.src = new URL('../intro/media/' + name + '.webp', import.meta.url).href
  }, { once: true })
  picture.src = new URL('../assets/faces/' + name + '-decision.webp', import.meta.url).href
  const stamp = el('span', 'verdict-seal')
  stamp.append(sealArt(kind))
  if (play && !reduced() && !document.hidden) stamp.classList.add('seal-press')
  center.classList.add('verdict-cameo')
  center.dataset.judge = kind
  center.setAttribute('aria-hidden', 'true')
  center.replaceChildren(el('span', 'sr-only', center.textContent), picture, stamp)
  stage.classList.add('with-verdict-seal')
}
