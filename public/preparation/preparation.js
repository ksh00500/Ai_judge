const styleNames = { standard: '기본 판사', gamer: '방구석 게이머 판사', detective: '탐정 판사' }
export { styleNames }

function message(element, error) {
  element.textContent = error?.message ?? ''
  element.hidden = !error
}

export function showEntry(root, caseId, onCreate, onJoin) {
  root.innerHTML = `
    <section class="entry-head">
      <div class="court-seal" aria-hidden="true"><img src="/assets/justice.svg" alt=""></div>
      <h1>30초 공방</h1>
      <p>상대와 주장을 주고받고, 판결문에서 근거를 확인하세요.</p>
    </section>
    <div class="entry-grid">
      <section class="panel entry-card">
        <h2>새 사건 만들기</h2>
        <form id="create-case">
          <label for="case-title">사건 제목</label>
          <input id="case-title" name="title" maxlength="100" placeholder="예: 예약금 환불" required>
          <button class="primary">사건 만들기</button>
          <p class="error" role="alert" hidden></p>
        </form>
      </section>
      <section class="panel entry-card">
        <h2>초대받은 사건에 참가</h2>
        <form id="join-case">
          <label for="case-id-entry">사건 ID</label>
          <input id="case-id-entry" name="case" autocomplete="off" spellcheck="false" required>
          <label for="invite-entry">초대 코드</label>
          <input id="invite-entry" name="code" autocomplete="off" spellcheck="false" required>
          <button class="secondary">참가하기</button>
          <p class="error" role="alert" hidden></p>
        </form>
      </section>
    </div>`
  root.querySelector('#case-id-entry').value = caseId ?? ''
  for (const [id, action] of [['#create-case', onCreate], ['#join-case', onJoin]]) {
    const form = root.querySelector(id)
    form.addEventListener('submit', async event => {
      event.preventDefault()
      const button = form.querySelector('button')
      const status = form.querySelector('.error')
      const data = new FormData(form)
      button.disabled = true
      message(status, null)
      try { await action(data) } catch (error) { message(status, error) }
      finally { button.disabled = false }
    })
  }
}

export function showPreparation(root, initial, command) {
  root.innerHTML = `
    <div class="page-title"><p class="eyebrow">사건 준비</p><h1 id="title"></h1></div>
    <div class="preparation-grid">
      <div class="panel prep-material">
        <h2>판사와 참고 자료</h2>
        <form id="prep-form">
          <label for="judge">판사</label>
          <select id="judge"><option value="standard">기본 판사</option><option value="gamer">방구석 게이머 판사</option><option value="detective">탐정 판사</option></select>
          <div class="field-group">
            <label for="third-party">제3자 의견 <span class="optional">선택</span></label>
            <textarea id="third-party" rows="3" maxlength="4000" placeholder="당사자 외에 참고할 의견이 있다면 적어 주세요."></textarea>
            <label for="relationship">작성자와 사건의 관계</label>
            <input id="relationship" maxlength="100" placeholder="예: 공동 예약에 참여한 친구">
          </div>
          <div class="field-group">
            <label for="common-text">양쪽이 인정하는 내용 <span class="optional">선택</span></label>
            <textarea id="common-text" rows="3" maxlength="4000" placeholder="예: 5월에 예약금을 낸 사실은 양쪽 모두 인정해요."></textarea>
          </div>
          <div class="button-row">
            <button class="secondary" type="submit">자료 저장</button>
            <button class="secondary" id="confirm-common" type="button">이 문구 확인</button>
          </div>
          <p id="common-status" class="quiet" aria-live="polite"></p>
        </form>
      </div>
      <aside class="prep-aside">
        <section class="panel prep-status">
          <h2>참가 상태</h2>
          <ul class="participants">
            <li><span class="side-badge side-a">A</span><strong id="role-a"></strong><span id="ready-a"></span></li>
            <li><span class="side-badge side-b">B</span><strong id="role-b"></strong><span id="ready-b"></span></li>
          </ul>
          <div id="invitation" hidden>
            <button type="button" class="secondary" id="invite">초대 코드 발급</button>
            <div id="invite-details" hidden>
              <label for="invite-link">참가 링크</label><input id="invite-link" readonly>
              <label for="invite-code">초대 코드</label><input id="invite-code" readonly>
              <p id="invite-expiry" class="quiet"></p>
            </div>
          </div>
        </section>
        <section class="panel ready-panel">
          <p>양쪽이 준비하면 공통 타이머가 바로 시작돼요.</p>
          <button type="button" class="primary" id="ready">준비 완료</button>
        </section>
        <p id="prep-status" aria-live="polite"></p>
      </aside>
    </div>`

  const controls = new Map([...root.querySelectorAll('[id]')].map(element => [element.id, element]))
  const $ = id => controls.get(id)
  let latest = initial
  let draftRevision = initial.preparation.revision
  let dirty = false
  let edits = 0
  let busy = false
  $('title').textContent = initial.title
  $('judge').disabled = initial.my_side !== 'A'
  $('role-a').textContent = initial.my_side === 'A' ? '나' : '상대'
  $('role-b').textContent = initial.my_side === 'B' ? '나' : '상대'

  function update(view) {
    if (view.last_event_id < latest.last_event_id) return
    latest = view
    const p = view.preparation
    if (!dirty) {
      draftRevision = p.revision
      $('judge').value = p.judge_style
      $('third-party').value = p.third_party?.text ?? ''
      $('relationship').value = p.third_party?.author_relationship ?? ''
      $('common-text').value = p.common_text ?? ''
    }
    $('ready-a').textContent = p.ready.A ? '준비 완료' : '대기'
    $('ready-b').textContent = !view.b_joined ? '미참가' : p.ready.B ? '준비 완료' : '대기'
    $('invitation').hidden = view.my_side !== 'A' || view.b_joined
    $('confirm-common').disabled = !p.common_revision || busy
    $('confirm-common').textContent = p.confirmed[view.my_side] ? '문구 확인 해제' : '이 문구 확인'
    $('common-status').textContent = p.common_text
      ? '공동 문구 확인 · A ' + (p.confirmed.A ? '완료' : '대기') + ' · B ' + (p.confirmed.B ? '완료' : '대기')
      : '저장된 공동 문구가 없어요.'
    $('ready').textContent = p.ready[view.my_side] ? '준비 취소' : '준비 완료'
    $('ready').disabled = busy
  }

  async function act(work) {
    if (busy) return
    busy = true
    update(latest)
    $('prep-status').textContent = ''
    try { await work() }
    catch (error) { $('prep-status').textContent = error.message }
    finally { busy = false; update(latest) }
  }

  $('prep-form').addEventListener('input', () => {
    dirty = true
    edits += 1
  })
  $('prep-form').addEventListener('submit', event => {
    event.preventDefault()
    void act(async () => {
      const third = $('third-party').value
      const relation = $('relationship').value
      if (third.trim() && !relation.trim()) throw new Error('제3자 의견에 작성자의 관계를 입력해 주세요.')
      const body = {
        expected_revision: draftRevision,
        third_party: third.trim() ? { text: third, author_relationship: relation } : null,
        common_text: $('common-text').value.trim() ? $('common-text').value : null
      }
      // Preserve the original submitter when nothing about their evidence was edited.
      const old = latest.preparation.third_party
      if (old?.text === third && old?.author_relationship === relation || !old && !body.third_party) delete body.third_party
      if (latest.my_side === 'A') body.judge_style = $('judge').value
      const submittedEdits = edits
      try {
        const result = await command('/preparation', 'PATCH', body)
        dirty = edits !== submittedEdits
        draftRevision = Math.max(latest.preparation.revision, result.preparation.revision)
        update(result)
        $('prep-status').textContent = '참고 자료를 저장했어요.'
      } catch (error) {
        dirty = true
        if (error.code === 'REVISION_CONFLICT') {
          draftRevision = latest.preparation.revision
          $('prep-status').textContent = '다른 참가자가 자료를 바꿨어요. 초안을 확인한 뒤 다시 저장해 주세요.'
          return
        }
        throw error
      }
    })
  })
  $('confirm-common').addEventListener('click', () => void act(async () => {
    if (dirty) throw new Error('먼저 편집한 자료를 저장해 주세요.')
    update(await command('/common-confirmation/me', 'PUT', {
      common_revision: latest.preparation.common_revision, confirmed: !latest.preparation.confirmed[latest.my_side]
    }))
  }))
  $('ready').addEventListener('click', () => void act(async () => {
    if (dirty) throw new Error('먼저 편집한 자료를 저장해 주세요.')
    update(await command('/readiness/me', 'PUT', {
      preparation_revision: latest.preparation.revision, ready: !latest.preparation.ready[latest.my_side]
    }))
  }))
  $('invite').addEventListener('click', () => void act(async () => {
    const result = await command('/invite', 'POST', {})
    $('invite-link').value = location.origin + '/?case=' + latest.case_id
    $('invite-code').value = result.invite_code
    $('invite-expiry').textContent = '만료 · ' + new Date(result.expires_at).toLocaleTimeString('ko-KR')
    $('invite-details').hidden = false
  }))
  for (const input of ['invite-link', 'invite-code']) $(input).addEventListener('focus', event => event.target.select())
  update(initial)
  return { update }
}
