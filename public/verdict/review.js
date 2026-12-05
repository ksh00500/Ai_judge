import { styleNames } from '../preparation/preparation.js'

export const REVIEW_MS = 15_000

export function showReview(root, judgeStyle) {
  root.innerHTML = `
    <section class="review-side side-a" aria-label="A측 근거">
      <div class="side-title"><span class="side-badge" aria-hidden="true">A</span><strong>A측 근거</strong><span class="review-count"></span></div>
      <div class="review-evidence"><ol aria-label="A측 최근 접수 문장"></ol><div class="plate" aria-hidden="true"></div></div>
      <p class="quiet">마감 기록 확정</p>
    </section>
    <section class="panel review-meter" aria-labelledby="review-status">
      <p class="review-judge"><img src="/assets/justice.svg" alt=""><span></span></p>
      <div class="review-dial" aria-hidden="true">
        <div class="review-track"></div><div class="review-fill"></div><div class="review-ticks"></div>
        <div class="review-needle"></div><div class="review-pivot"></div>
        <div class="review-reading"><strong id="review-time"></strong><span id="review-time-label">남은 검토 시간</span></div>
      </div>
      <progress class="review-progress" max="15" value="0" aria-label="검토 경과 시간"></progress>
      <h2 id="review-status" aria-live="polite" aria-atomic="true"></h2>
      <p id="review-detail" class="quiet"></p>
      <ol class="review-steps" aria-label="검토 단계"><li>마감본 확인</li><li>양쪽 근거 대조</li><li>판결문 준비</li></ol>
      <p class="quiet" id="review-connection" role="status" hidden></p>
    </section>
    <section class="review-side side-b" aria-label="B측 근거">
      <div class="side-title"><span class="side-badge" aria-hidden="true">B</span><strong>B측 근거</strong><span class="review-count"></span></div>
      <div class="review-evidence"><ol aria-label="B측 최근 접수 문장"></ol><div class="plate" aria-hidden="true"></div></div>
      <p class="quiet">마감 기록 확정</p>
    </section>`

  const find = selector => root.querySelector(selector)
  const dial = find('.review-dial')
  const progress = find('.review-progress')
  const timer = find('#review-time')
  const timerLabel = find('#review-time-label')
  const status = find('#review-status')
  const detail = find('#review-detail')
  const steps = [...root.querySelectorAll('.review-steps li')]
  const network = find('#review-connection')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const sides = [...root.querySelectorAll('.review-side')]
  find('.review-judge span').textContent = styleNames[judgeStyle]

  function messages(items) {
    for (const [index, side] of sides.entries()) {
      const own = items.filter(message => message.author_side === (index === 0 ? 'A' : 'B'))
      side.querySelector('.review-count').textContent = '접수 ' + own.length + '건'
      const cards = own.slice(-2).reverse().map(item => {
        const card = document.createElement('li')
        card.className = 'paper'
        card.dataset.seq = item.seq
        const label = document.createElement('small')
        label.textContent = '접수 ' + item.seq
        const text = document.createElement('p')
        text.textContent = item.text
        card.append(label, text)
        return card
      })
      if (!cards.length) {
        const empty = document.createElement('li')
        empty.className = 'quiet'
        empty.textContent = '접수된 문장이 없어요.'
        cards.push(empty)
      }
      side.querySelector('ol').replaceChildren(...cards)
    }
  }

  function update(remaining, jobStatus) {
    const seconds = Math.ceil(remaining / 1000)
    const shown = '00:' + String(seconds).padStart(2, '0')
    if (timer.textContent !== shown) {
      timer.textContent = shown
      progress.value = 15 - seconds
    }
    const elapsed = reduced.matches ? (15 - seconds) / 15 : 1 - remaining / REVIEW_MS
    dial.style.setProperty('--sweep', (elapsed * 270) + 'deg')
    dial.style.setProperty('--needle', (elapsed * 270 - 135) + 'deg')
    const nextLabel = remaining > 0 ? '남은 검토 시간' : '검토 기준 시간 경과'
    if (timerLabel.textContent !== nextLabel) timerLabel.textContent = nextLabel

    // The countdown is elapsed time. The text follows the actual evaluation state.
    let step = 0
    let heading = '마감된 접수 기록을 확인하고 있어요'
    let description = '이 사건의 A·B 접수 기록을 불러와요.'
    if (remaining === 0) {
      step = 2
      heading = '판결문을 준비하는 중이에요'
      description = '결과가 준비되면 판결문을 보여드려요.'
    } else if (jobStatus === 'completed') {
      step = 2
      heading = '판결문이 준비됐어요'
      description = '시간이 끝나면 판결문을 보여드려요.'
    } else if (jobStatus === 'running') {
      step = 1
      heading = '양쪽 근거를 대조하고 있어요'
      description = '접수 원문과 공동으로 확인한 문구를 검토해요.'
    }
    if (status.textContent !== heading) {
      status.textContent = heading
      detail.textContent = description
      steps.forEach((item, index) => {
        if (index === step) item.setAttribute('aria-current', 'step')
        else item.removeAttribute('aria-current')
      })
    }
  }

  function connection(text) {
    network.textContent = text
    network.hidden = !text
  }

  return { update, messages, connection }
}
