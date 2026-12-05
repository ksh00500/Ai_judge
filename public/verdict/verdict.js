import { styleNames } from '../preparation/preparation.js'
import { REVIEW_MS, showReview } from './review.js'

function element(tag, className, text) {
  const result = document.createElement(tag)
  if (className) result.className = className
  if (text !== undefined) result.textContent = text
  return result
}

export function showVerdict(root, view, draft, onRetry, onSource, onRefresh) {
  root.innerHTML = `
    <div class="case-heading"><div><p class="eyebrow">공방 종료</p><h1 id="verdict-title"></h1></div></div>
    <div class="review-layout" id="review"></div>
    <section class="panel ruling" id="ruling" aria-labelledby="verdict-title" aria-live="polite" hidden></section>
    <details class="panel archive">
      <summary>접수 기록</summary>
      <ol class="record-list"></ol>
    </details>
    <dialog id="evidence" aria-labelledby="evidence-title">
      <div class="dialog-head"><h2 id="evidence-title">인용한 원문</h2><button class="secondary" id="close-evidence">닫기</button></div>
      <p id="evidence-kind" class="quiet"></p><blockquote id="evidence-text"></blockquote>
    </dialog>`
  const $ = selector => root.querySelector(selector)
  const panel = $('#ruling')
  const reviewPanel = $('#review')
  const review = showReview(reviewPanel, view.preparation.judge_style)
  const evidence = $('#evidence')
  const reviewEnds = Date.parse(view.deadline_at) + REVIEW_MS
  let serverAnchor = Date.parse(view.server_now)
  let monotonicAnchor = performance.now()
  let evaluation = view.evaluation
  let verdict = null
  let frame
  let poll
  let previousButton
  let fingerprint
  let retrying = false
  $('#verdict-title').textContent = view.title
  const notice = element('p', 'unsent')
  panel.after(notice)
  function showDraft(value) {
    notice.hidden = !value?.text
    notice.textContent = value?.text ? '미전송 문장 · ' + value.text : ''
  }
  showDraft(draft)
  $('#close-evidence').addEventListener('click', () => evidence.close())
  evidence.addEventListener('close', () => previousButton?.focus())

  function addCitation(ref) {
    const button = element('button', 'secondary citation', '근거 보기')
    button.type = 'button'
    button.addEventListener('click', async () => {
      previousButton = button
      $('#evidence-kind').textContent = '출처를 불러오는 중이에요.'
      $('#evidence-text').textContent = ''
      evidence.showModal()
      try {
        const data = await onSource(ref)
        const kind = { message: '공방 문장', third_party: '제3자 의견', common_statement: '공동 인정 내용' }
        $('#evidence-kind').textContent = kind[data.kind] + ' · ' + data.submitted_by +
          (data.seq ? ' · 접수 ' + data.seq : '') +
          (data.author_relationship ? ' · ' + data.author_relationship : '')
        $('#evidence-text').textContent = data.text
      } catch (error) {
        $('#evidence-kind').textContent = error.message
      }
    })
    return button
  }

  function showRuling(job, verdict) {
    const signature = JSON.stringify([job, verdict])
    if (signature === fingerprint) return
    fingerprint = signature
    panel.replaceChildren()
    if (verdict) {
      panel.append(element('p', 'eyebrow', styleNames[verdict.presentation.judge_style]),
        element('h2', '', 'AI 판결문'))
      if (verdict.ratio) {
        const scores = element('div', 'scores')
        scores.append(element('strong', 'score side-a', 'A측 ' + verdict.ratio.a),
          element('span', 'score-divider', ':'),
          element('strong', 'score side-b', 'B측 ' + verdict.ratio.b))
        panel.append(scores, element('p', 'quiet', '가상 자료의 주장 지지도'))
      } else {
        panel.append(element('strong', 'held', '판단 보류'))
      }
      panel.append(element('p', 'verdict-text', verdict.presentation.verdict_text))
      if (verdict.common_statement_ref_id) {
        const shared = element('div', 'issue')
        shared.append(element('h3', '', '양쪽이 인정한 내용'), addCitation(verdict.common_statement_ref_id))
        panel.append(shared)
      }
      for (const issue of verdict.issues) {
        const item = element('div', 'issue')
        item.append(element('h3', '', issue.title), element('p', '', issue.reason))
        for (const ref of issue.ref_ids) item.append(addCitation(ref))
        panel.append(item)
      }
      if (verdict.additional_information.length) {
        const needed = element('ul', 'needed')
        for (const text of verdict.additional_information) needed.append(element('li', '', text))
        panel.append(element('h3', '', '추가로 확인할 자료'), needed)
      }
      return
    }
    if (job?.status === 'failed') {
      const failure = {
        budget_limited: ['AI 검토 사용 한도에 도달했어요', '접수 기록은 저장되어 있어요. 한도가 갱신되면 다시 시도해 주세요.'],
        input_limit: ['검토할 자료가 너무 길어요', '접수 기록은 저장되어 있어요. 자료를 줄인 새 사건으로 시작해 주세요.']
      }[job.failure_reason] ?? ['판결 처리 실패', '접수 기록은 보존되어 있어요.']
      panel.append(element('h2', '', failure[0]), element('p', '', failure[1]))
      if (job.attempt < 2 && job.failure_reason !== 'input_limit') {
        const retry = element('button', 'primary', '다시 시도')
        retry.disabled = retrying
        retry.addEventListener('click', async () => {
          if (retrying) return
          retrying = true
          retry.disabled = true
          try { await onRetry({ close_id: job.close_id, failed_attempt: job.attempt }) }
          catch (error) { panel.append(element('p', 'error', error.message)) }
          finally { retrying = false; retry.disabled = false }
        })
        panel.append(retry)
      }
    }
  }

  function paint() {
    cancelAnimationFrame(frame)
    const elapsed = performance.now() - monotonicAnchor
    const remaining = Math.max(0, Math.min(REVIEW_MS, reviewEnds - serverAnchor - elapsed)) || 0
    const visible = evaluation?.status !== 'failed' && (!verdict || remaining > 0)
    reviewPanel.hidden = !visible
    panel.hidden = visible
    if (!visible) {
      clearInterval(poll)
      poll = undefined
      showRuling(evaluation, verdict)
      return
    }
    fingerprint = undefined
    review.update(remaining, evaluation?.status)
    if (remaining > 0) frame = requestAnimationFrame(paint)
    else poll ??= setInterval(onRefresh, 2500)
  }

  function syncServerTime(value) {
    const time = Date.parse(value)
    const now = performance.now()
    if (time > serverAnchor + (now - monotonicAnchor)) {
      serverAnchor = time
      monotonicAnchor = now
    }
  }

  function update(data) {
    syncServerTime(data.server_now)
    evaluation = data.evaluation
    verdict = data.verdict
    paint()
  }

  function messages(items) {
    if (!reviewPanel.hidden) review.messages(items)
    $('.record-list').replaceChildren(...items.map(item => {
      const li = element('li', 'record-entry')
      li.dataset.seq = item.seq
      li.append(element('strong', '', item.author_side + '측 · 접수 ' + item.seq), element('p', '', item.text))
      return li
    }))
  }
  paint()
  return { update, messages, showDraft, syncServerTime, connection: review.connection,
    destroy() { cancelAnimationFrame(frame); clearInterval(poll) } }
}
