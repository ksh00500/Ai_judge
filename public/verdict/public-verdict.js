import { action, dialog, el, errorNote, heading, impact, judgeNames, judgeAssets, link, timeDisplay } from '../preparation/public-kit.js'
import { mountVerdictSeal } from '../debate/public-effects.js'
import { resultCardButton } from './public-share.js'

function showAll(records, opener) {
  const list = el('ol', 'all-records')
  for (const row of records) list.append(el('li', '', row.author_side + ' ' + row.seq + ' · ' + row.text))
  if (!list.children.length) list.append(el('li', '', '마감 전 접수한 문장이 없어요.'))
  dialog('접수 기록', list, opener)
}

function recorder(records) {
  return action('접수 기록 보기', event => showAll(records(), event.currentTarget), true)
}

export function showPublicReview(root, room, state, { now, records, retry }) {
  root.replaceChildren()
  heading(root, room.title, '공방 마감', '접수된 문장과 준비 자료로 판결을 만들어요.')
  const grid = el('div', 'review-grid')
  const visual = el('div', 'review-visual')
  const ring = el('div', 'ring ring-entry')
  const digits = el('strong', '', '00:15')
  digits.setAttribute('role', 'timer')
  digits.setAttribute('aria-live', 'off')
  const ringCopy = el('p', '', '검토 남은 시간')
  const center = el('div')
  center.append(digits, ringCopy)
  ring.append(center)
  visual.append(ring)
  const copy = el('section', 'panel review-copy')
  const title = el('h2', '', 'AI 검토 중')
  const hint = el('p', '', '양쪽이 보낸 문장과 근거를 함께 살펴보고 있어요.')
  const results = el('div')
  const actions = el('div', 'actions')
  actions.append(recorder(records))
  const error = errorNote()
  const identity = el('div', 'review-judge')
  const style = room.preparation?.judge_style ?? 'standard'
  const portrait = el('img')
  portrait.alt = ''
  portrait.src = new URL('../assets/faces/' + (judgeAssets[style] ?? 'justice') + '-focus.webp', import.meta.url).href
  portrait.onerror = () => portrait.remove()
  const byline = el('div')
  byline.append(el('span', '', judgeNames[style]), title)
  identity.append(portrait, byline)
  copy.append(identity, hint, results, actions, error)
  grid.append(visual, copy)
  root.append(grid)
  let active
  function updateClock() {
    const reviewUntil = state?.review_until ?? new Date(Date.parse(room.deadline_at) + 15_000)
    const remaining = Date.parse(reviewUntil) - now()
    const time = timeDisplay(remaining)
    if (digits.textContent !== time) digits.textContent = time
    ring.style.setProperty('--review-angle', Math.min(360, Math.max(0, (15_000 - remaining) * .024)) + 'deg')
    const mode = remaining > 0 ? 'review' : state?.status ?? 'queued'
    if (mode === active) return
    active = mode
    const label = mode === 'budget_limited' ? 'AI 검토 한도에 도달했어요'
      : mode === 'failed' ? '판결을 가져오지 못했어요'
        : mode === 'review' ? 'AI 검토 중' : '판결을 기다리고 있어요'
    title.textContent = label
    ringCopy.textContent = mode === 'review' ? '검토 남은 시간'
      : mode === 'failed' || mode === 'budget_limited' ? '검토 중단' : '결과 대기'
    hint.textContent = mode === 'review' ? '양쪽이 보낸 문장과 근거를 함께 살펴보고 있어요.'
      : mode === 'budget_limited' ? '이번 공방의 접수 기록을 계속 읽을 수 있어요.'
        : mode === 'failed' ? '접수 기록을 보관했어요.' : '판결이 준비되면 바로 표시해요.'
    actions.replaceChildren(recorder(records))
    if (mode === 'failed' && state?.can_retry) {
      actions.prepend(action('다시 검토하기', async event => {
        const button = event.currentTarget
        button.disabled = true
        try { await retry(state) } catch (failure) { error.textContent = failure.message; button.disabled = false }
      }))
    }
    results.replaceChildren(...['A', 'B'].map(side => {
      const row = el('div', 'receipt recap tag-' + side.toLowerCase())
      row.append(el('strong', '', side + ' 쪽 접수'), el('span', '', records().filter(x => x.author_side === side).length + '건'))
      return row
    }))
  }
  updateClock()
  return { updateClock }
}

function winningSide({ ratio, fallback, outcome }) {
  if (!ratio || fallback || outcome === 'held') return null
  const { a, b } = ratio
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a + b !== 100 || a === b) return null
  return a > b ? 'A' : 'B'
}

// Private participant view only. The model selects a reference, never the quoted text.
async function showDecisive(stage, winner, pick, records, source, animate, sound) {
  if (!winner || pick?.side !== winner || !['support', 'rebuttal'].includes(pick.criterion) ||
      typeof pick.reason !== 'string' || !pick.reason.trim() ||
      typeof pick.ref_id !== 'string' || !/^m-[1-9]\d*$/.test(pick.ref_id)) return
  const seq = Number(pick.ref_id.slice(2))
  if (!Number.isSafeInteger(seq)) return
  const rows = records().filter(row => row.seq === seq)
  let text
  if (rows.length) {
    if (rows.length !== 1 || rows[0].author_side !== winner) return
    text = rows[0].text
  } else {
    let cited
    try { cited = await source(pick.ref_id) } catch { return }
    if (!stage.isConnected || cited?.ref_id !== pick.ref_id || cited.kind !== 'message' ||
        cited.seq !== seq || cited.submitted_by !== winner) return
    text = cited.text
  }
  if (typeof text !== 'string' || !text.trim()) return
  const card = el('section', 'decisive-card tag-' + winner.toLowerCase())
  if (animate) card.classList.add('decisive-enter')
  const ticket = el('div', 'decisive-ticket')
  ticket.append(el('strong', '', winner), el('span', '', '접수 ' + seq + '번'))
  const body = el('div', 'decisive-copy')
  const top = el('div', 'decisive-title')
  top.append(el('h2', '', '승부를 가른 한마디'),
    el('span', '', pick.criterion === 'support' ? '핵심 근거' : '핵심 반박'))
  const quote = el('blockquote', 'decisive-quote', text)
  const detail = action('원문 보기', event => {
    dialog(winner + ' 쪽 · 접수 ' + seq + '번', el('p', 'record-text', text), event.currentTarget)
  }, true)
  detail.classList.add('decisive-open')
  const bottom = el('div', 'decisive-reason')
  bottom.append(el('p', '', pick.reason), detail)
  body.append(top, quote, bottom)
  card.append(ticket, body)
  stage.after(card)
  sound?.cue('stamp', animate ? .46 : .32)
}

export function showPublicVerdict(root, room, verdict, { source, records, animate, sound }) {
  const held = verdict.outcome === 'held'
  root.replaceChildren()
  const label = held ? '이전 판결 기록' : verdict.fallback ? '판결문 · 기본 비율' : 'AI 판결문'
  heading(root, room.title, label, judgeNames[verdict.presentation.judge_style])
  const panel = el('section', 'panel verdict-panel')
  const error = errorNote()
  const winner = winningSide(verdict)
  const strong = winner && Math.max(verdict.ratio.a, verdict.ratio.b) >= 70
  const play = animate && !matchMedia('(prefers-reduced-motion: reduce)').matches
  if (verdict.ratio) {
    const stage = el('div', 'result-stage')
    if (play) stage.classList.add('result-enter')
    const score = el('div', 'score')
    score.setAttribute('aria-label', '판결 비율 A ' + verdict.ratio.a + ' 대 B ' + verdict.ratio.b)
    for (const side of ['a', 'b']) {
      if (side === 'b') score.append(el('span', '', '대'))
      const value = el('div', 'tag-' + side, side.toUpperCase() + ' 쪽')
      value.append(el('strong', '', String(verdict.ratio[side])))
      if (strong && side.toUpperCase() === winner) {
        value.classList.add('score-dominant')
        value.append(el('span', 'winner-stamp', '압승'))
      }
      score.append(value)
    }
    const bar = el('div', 'ratio-bar')
    bar.setAttribute('aria-hidden', 'true')
    bar.style.setProperty('--ratio-a', verdict.ratio.a + 'fr')
    bar.style.setProperty('--ratio-b', verdict.ratio.b + 'fr')
    bar.append(el('i'), el('i'))
    score.append(bar)
    stage.append(score)
    if (!held) mountVerdictSeal(stage, verdict.presentation.judge_style, play)
    if (play) impact(stage, strong ? winner + ' 쪽 압승!' : '판결 나왔다!', { kind: 'verdict', side: winner })
    panel.append(stage)
    if (verdict.decisive) void showDecisive(stage, winner, verdict.decisive, records, source, play, animate ? sound : null)
  }
  panel.append(el('h2', '', '판결 이유'),
    el('blockquote', '', verdict.presentation.verdict_text))
  for (const gap of verdict.additional_information ?? []) panel.append(el('p', '', gap))
  for (const issue of verdict.issues) {
    const block = el('section', 'block')
    block.append(el('h3', '', issue.title), el('p', '', issue.reason))
    const sources = el('div', 'actions')
    for (const ref of issue.ref_ids) {
      const button = action('근거 ' + ref + ' 보기', async () => {
        button.disabled = true
        try {
          const cited = await source(ref)
          // Restore focus to the enabled trigger when the native dialog closes.
          button.disabled = false
          button.focus({ preventScroll: true })
          dialog('인용 근거 · ' + ref, el('p', 'record-text', cited.text), button)
        } catch (failure) { error.textContent = failure.message }
        finally { button.disabled = false }
      }, true)
      sources.append(button)
    }
    block.append(sources)
    panel.append(block)
  }
  const actions = el('div', 'actions')
  if (verdict.ratio && !held) actions.append(resultCardButton({
    ratio: verdict.ratio, style: verdict.presentation.judge_style, fallback: verdict.fallback
  }))
  actions.append(recorder(records), link('공개 미리보기', '/?case=' + room.case_id + '&publication=1'))
  panel.append(error, actions)
  root.append(panel)
}
