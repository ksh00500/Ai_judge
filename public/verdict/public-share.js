import { action, el, judgeAssets, judgeNames } from '../preparation/public-kit.js'

const phrases = ['없음', '한 판 더?', '이건 인정!', '다음엔 내가 이긴다!']
const ink = '#0b1b1b', paper = '#ffefd3', gold = '#efc276', mint = '#85ebc2', coral = '#ff967c'
const display = 'italic 900 64px JfShareLogo, "Arial Black", Arial, sans-serif'
const type = '900 44px "Malgun Gothic", "Apple SD Gothic Neo", sans-serif'

function polygon(ctx, points, color) {
  ctx.fillStyle = color
  ctx.beginPath()
  for (const [x, y] of points) ctx.lineTo(x, y)
  ctx.closePath()
  ctx.fill()
}

function ring(ctx, x, y, radius, color, width = 0) {
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, 2 * Math.PI)
  if (width) {
    ctx.lineWidth = width
    ctx.strokeStyle = color
    ctx.stroke()
  } else {
    ctx.fillStyle = color
    ctx.fill()
  }
}

function star(ctx, x, y, r, color) {
  const s = r * .23
  polygon(ctx, [[x,y-r],[x+s,y-s],[x+r,y],[x+s,y+s],[x,y+r],[x-s,y+s],[x-r,y],[x-s,y-s]], color)
}

function label(ctx, text, x, y, size, color, width, font = type) {
  ctx.font = font.replace(/\d+px/, size + 'px')
  ctx.fillStyle = color
  ctx.fillText(text, x, y, width)
}

function portrait(ctx, photo, y, base, tall) {
  const pivot = base - (base - y) * .42
  const halo = tall ? 394 : 251
  ctx.save()
  ctx.beginPath()
  ctx.rect(31, y, 1018, base - y)
  ctx.clip()
  for (const [sign, shade, tint] of [[-1,'#16453c',mint],[1,'#552e2c',coral]]) {
    ctx.save()
    ctx.translate(540, pivot)
    ctx.scale(sign, 1)
    ctx.fillStyle = shade
    ctx.fillRect(0, -1100, 540, 2200)
    ctx.globalAlpha = .11
    for (let j = -12; j <= 12; j++) {
      ctx.rotate(j * .136)
      polygon(ctx, [[0,0],[1300,0],[1300,64]], tint)
      ctx.rotate(-j * .136)
    }
    ctx.globalAlpha = .20
    for (let x = 511; x > 308; x -= 14) {
      for (let k = -35; k <= 36; k++) ring(ctx, x, k * 16 + x % 4 * 4, (x - 303) / 41, tint)
    }
    ctx.restore()
    if (!tall) {
      const x = 540 + sign * 369, side = sign < 0 ? 'A' : 'B'
      label(ctx, side, x, pivot + 20, 194, ink, 167, display)
      label(ctx, side, x, pivot + 11, 194, tint, 167, display)
    }
  }
  ring(ctx, 540, pivot, halo, gold)
  ring(ctx, 540, pivot, halo - 14, '#bc823c', 4)
  ring(ctx, 540, pivot, halo - 25, '#fae4b4', 4)
  const size = (base - y) * (tall ? .89 : 1.14)
  if (photo) {
    const w = Math.min(tall ? 752 : 616, size)
    ctx.drawImage(photo, 540 - w / 2, y + 16, w, w * photo.naturalHeight / photo.naturalWidth)
  } else {
    label(ctx, 'JF', 540, pivot, 204, ink, 345, display)
  }
  for (const s of [-1,1]) {
    if (tall) {
      const x = 528 + s * 390, side = s < 0 ? 'A' : 'B'
      ctx.strokeStyle = ink
      ctx.lineJoin = 'round'
      ctx.lineWidth = 19
      ctx.font = display.replace('64px', '178px')
      ctx.strokeText(side, x, pivot + 28, 156)
      ctx.strokeText(side, x, pivot + 37, 156)
      label(ctx, side, x, pivot + 28, 178, s < 0 ? mint : coral, 156, display)
    }
    if (s < 0) star(ctx, 540 - (tall ? 365 : 273), y + 87, 28, paper)
    star(ctx, 540 + s * (tall ? 445 : 315), base - 56, 17, gold)
  }
  ctx.restore()
}

function seal(ctx, x, y, fallback, tall) {
  ctx.save()
  ctx.translate(x, y)
  if (!tall) ctx.scale(.85, .85)
  ctx.rotate(-.19)
  const edge = []
  for (let i = 0; i < 56; i++) {
    const angle = i * Math.PI / 28, radius = i % 2 ? 81 : 89
    edge.push([radius * Math.cos(angle), radius * Math.sin(angle)])
  }
  polygon(ctx, edge, gold)
  ring(ctx, 0, 0, 74, ink)
  ring(ctx, 0, 0, 65, gold, 3)
  if (fallback) {
    label(ctx, '기본', 0, -19, 35, gold, 92)
    label(ctx, '비율', 0, 20, 35, gold, 92)
  } else {
    star(ctx, 0, -40, 11, gold)
    star(ctx, 0, 42, 11, gold)
    label(ctx, '판결', 0, 0, 44, gold, 107)
  }
  ctx.restore()
}

// Draw from approved public artwork, integer scores and preset phrases only.
// Never rasterize the page or read room data, chat, identity or invite fields.
function paint(canvas, { a, b, style, fallback }, photo, tall, phrase) {
  const height = tall ? 1920 : 1080
  const header = tall ? 231 : 139
  const base = (tall ? 1150 : 588) - (phrase ? 40 : 0)
  const bottom = height - (tall ? 214 : 142) - (phrase ? 70 : 0)
  canvas.width = 1080
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: false })
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = ink
  ctx.fillRect(0, 0, 1080, height)
  ctx.lineWidth = 4
  ctx.strokeStyle = gold
  ctx.strokeRect(18, 18, 1044, height - 36)
  ctx.lineWidth = 1
  ctx.strokeRect(27, 27, 1026, height - 54)
  const logoY = (header + 30) / 2
  label(ctx, 'JUDGEFIGHT', 540, logoY, tall ? 99 : 70, paper, 660, display)
  for (const s of [-1,1]) {
    star(ctx, 540 + s * 390, logoY, 23, gold)
    star(ctx, 540 + s * 439, logoY, 11, gold)
    star(ctx, 540 + s * 477, logoY, 6, gold)
  }
  portrait(ctx, photo, header, base, tall)
  ctx.fillStyle = gold
  for (const line of [header, base]) ctx.fillRect(31, line - 2, 1018, 4)
  seal(ctx, 897, header + (tall ? 155 : 90), fallback, tall)
  const name = judgeNames[style], half = style === 'gamer' ? 265 : 205
  ctx.save()
  ctx.translate(540, base)
  ctx.rotate(-.032)
  for (const [size, offset, fill] of [[half+7,7,ink],[half,0,gold]]) {
    polygon(ctx, [[-size+20,-43+offset],[size,-43+offset],[size-20,43+offset],[-size,43+offset]],fill)
  }
  label(ctx, name, 0, -1, 39, ink, half*2-92)
  ctx.restore()
  const middle = (base + bottom) / 2 + 10
  for (const [s, score, color] of [[-1,a,mint],[1,b,coral]]) {
    const x = 523 + s * 240
    const size = tall ? 304 : 242
    const max = score === 100 ? 365 : 354
    label(ctx, String(score), x, middle + 11, size, s < 0 ? '#326657' : '#794036', max, display)
    label(ctx, String(score), x, middle, size, color, max, display)
  }
  for (const s of [-1,1]) star(ctx, 540, middle + s * 44, 24, gold)
  ctx.fillStyle = mint
  ctx.fillRect(83, bottom - 10, 914 * a / 100, 20)
  ctx.fillStyle = coral
  ctx.fillRect(997 - 914 * b / 100, bottom - 10, 914 * b / 100, 20)
  if (a && b) {
    const joint = 83 + 914 * a / 100
    polygon(ctx, [[joint,-10+bottom],[joint+7,-10+bottom],[joint,10+bottom],[joint-7,10+bottom]], ink)
  }
  if (phrase) label(ctx, phrases[phrase], 540, bottom + (tall ? 85 : 58), 47, paper, 840)
  const urlY = height - (tall ? 99 : 75)
  label(ctx, 'judgefight.keyda.site', 540, urlY, tall ? 47 : 39, gold, 633, 'bold 40px Arial, sans-serif')
  ctx.fillStyle = gold
  for (const s of [-1, 1]) ctx.fillRect(s < 0 ? 83 : 833, urlY - 1, 164, 3)
  const text = [fallback ? '기본 비율' : '판결', name, 'A ' + a + ' 대 B ' + b, phrase ? phrases[phrase] : ''].filter(Boolean)
  canvas.setAttribute('aria-label', text.join(' · '))
}

async function loadPortrait(style) {
  const id = judgeAssets[style]
  for (const path of ['../assets/faces/' + id + '-decision.webp', '../intro/media/' + id + '.webp']) {
    const image = new Image()
    image.src = new URL(path, import.meta.url).href
    try {
      await image.decode()
      if (image.naturalWidth) return image
    } catch { /* Try the original portrait, then a brand monogram. */ }
  }
  return null
}

function choices(name, title, options, selected) {
  const group = el('fieldset', 'jf-share-options')
  group.append(el('legend', '', title))
  const grid = el('div')
  options.forEach((text, index) => {
    const label = el('label'), input = el('input')
    input.type = 'radio'
    input.name = name
    input.checked = index === 0
    input.addEventListener('change', () => { if (input.checked) selected(index) })
    label.append(input, el('span', '', text))
    grid.append(label)
  })
  group.append(grid)
  return group
}

function openEditor(result, opener) {
  const dialog = el('dialog', 'jf-share')
  dialog.setAttribute('aria-label', '결과 카드 만들기')
  const top = el('header')
  const close = action('닫기', () => dialog.close(), true)
  top.append(el('h2', '', '결과 카드 만들기'), close)
  const content = el('div', 'jf-share-layout')
  const preview = el('div', 'jf-share-preview')
  const canvas = el('canvas')
  canvas.setAttribute('role', 'img')
  canvas.hidden = true
  preview.append(canvas)
  const settings = el('section', 'jf-share-settings')
  let tall = false, phrase = 0, file, version = 0
  const ready = Promise.all([
    loadPortrait(result.style),
    document.fonts?.load('italic 900 64px JfShareLogo').catch(() => {})
  ])
  const formats = choices('jf-format', '이미지 크기', ['정사각형 1:1', '스토리 9:16'], index => {
    tall = index === 1
    void update()
  })
  const prompts = choices('jf-phrase', '한마디 추가', phrases, index => { phrase = index; void update() })
  const note = el('p', 'jf-share-note', '주제와 대화, 닉네임은 카드에 표시되지 않아요.')
  const status = el('p', 'jf-share-status')
  status.setAttribute('role', 'status')
  const buttons = el('div', 'jf-share-buttons')
  const download = action('PNG 저장', () => {
    if (!file) return
    const a = el('a')
    a.href = URL.createObjectURL(file)
    a.download = file.name
    dialog.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 30_000)
  })
  const share = action('공유하기', async () => {
    if (!file) return
    try { await navigator.share({ files: [file] }) }
    catch (error) {
      if (error.name !== 'AbortError') status.textContent = '이 기기에서는 PNG를 저장한 뒤 공유해 주세요.'
    }
  }, true)
  buttons.append(download, share)
  settings.append(formats, prompts, note, status, buttons)
  content.append(preview, settings)
  dialog.append(top, content)
  async function update() {
    const current = ++version
    file = null
    share.hidden = true
    download.disabled = true
    status.textContent = '카드를 만들고 있어요.'
    try {
      const [photo] = await ready
      if (current !== version || !dialog.open) return
      paint(canvas, result, photo, tall, phrase)
      canvas.hidden = false
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
      if (current !== version || !dialog.open) return
      if (!blob) throw new Error()
      file = new File([blob], 'judgefight-' + (tall ? 'story' : 'square') + '.png', { type: 'image/png' })
      download.disabled = false
      status.textContent = 'PNG · 1080 × ' + canvas.height
      try { share.hidden = !(navigator.share && navigator.canShare?.({ files: [file] })) }
      catch { share.hidden = true }
    } catch {
      if (current === version) status.textContent = '카드 생성에 실패했어요. 크기를 다시 선택해 주세요.'
    }
  }
  dialog.addEventListener('close', () => {
    version++
    file = null
    dialog.remove()
    if (opener.isConnected) opener.focus({ preventScroll: true })
  }, { once:true })
  document.body.append(dialog)
  dialog.showModal()
  close.focus()
  void update()
}

export function resultCardButton({ ratio, style, fallback }) {
  const { a, b } = ratio ?? {}
  const safe = { a, b, style: Object.hasOwn(judgeNames, style) ? style : 'standard', fallback: Boolean(fallback) }
  const button = action('결과 카드 만들기', () => openEditor(safe, button))
  button.disabled = !Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a + b !== 100
  button.classList.add('jf-share-open')
  button.setAttribute('aria-haspopup', 'dialog')
  return button
}
