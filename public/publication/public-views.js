import { action, api, el, errorNote, field, heading, link } from '../preparation/public-kit.js'

const publicationLabels = {
  not_prepared: '공개본을 아직 만들지 않았어요.', awaiting_consent: '아직 게시되지 않았어요.',
  published: '공개했어요.', withdrawn: '공개를 종료했어요.', moderation_hidden: '게시가 중단됐어요.'
}

function resultText(record) {
  return record.ratio ? 'A ' + record.ratio.a + ' 대 ' + record.ratio.b : '판단 보류'
}

function previewBox(preview) {
  const box = el('section', 'paper-preview')
  box.append(el('h2', '', preview.title), el('p', '', preview.aliases.a + ' · ' + preview.aliases.b),
    el('strong', '', resultText(preview)), el('p', 'record-text', preview.summary))
  if (preview.excerpts?.length) {
    box.append(el('h3', '', '공개 발췌'))
    for (const excerpt of preview.excerpts) box.append(el('blockquote', '', excerpt.text))
  }
  return box
}

export async function showPublicList(root) {
  root.replaceChildren()
  heading(root, '공개 판결', '', '친구들이 공개에 동의한 공방을 읽어 보세요.')
  const grid = el('div', 'public-list')
  const error = errorNote()
  const panel = el('section', 'panel')
  panel.append(grid, error)
  root.append(panel)
  const next = action('더 보기', () => load(cursor), true)
  panel.append(next)
  let cursor
  async function load(after) {
    next.disabled = true
    error.textContent = ''
    try {
      const data = await api('/public/verdicts' + (after ? '?cursor=' + encodeURIComponent(after) : ''))
      if (!after) grid.replaceChildren()
      if (!after && !data.items.length) grid.append(el('p', '', '지금 볼 수 있는 공개 판결이 없어요.'))
      for (const item of data.items) {
        const card = el('article', 'public-entry')
        const title = el('h2')
        title.append(link(item.title, '/p/' + item.public_id, 'entry-link'))
        card.append(title, el('p', 'record-text', item.summary),
          el('p', 'public-score', item.aliases.a + ' · ' + item.aliases.b + ' / ' + resultText(item)))
        grid.append(card)
      }
      cursor = data.next_cursor
      next.hidden = !cursor
    } catch (failure) { error.textContent = failure.message }
    finally { next.disabled = false }
  }
  await load()
}

export async function showPublicDetail(root, id) {
  let record
  try { record = await api('/p/' + encodeURIComponent(id)) }
  catch (failure) {
    if (failure.status !== 404) throw failure
    root.replaceChildren()
    heading(root, '공개가 종료된 판결이에요', '')
    root.append(link('공개 목록', '/public'))
    return
  }
  root.replaceChildren()
  heading(root, record.title, '공개 판결')
  const content = el('div', 'panel')
  content.append(previewBox(record))
  const details = el('details')
  details.append(el('summary', '', '이 공개 판결 신고하기'))
  const form = el('form')
  const label = el('label', 'field', '신고 사유')
  const select = el('select', 'fill')
  for (const [value, text] of [['privacy','개인정보'],['abuse','불쾌한 내용'],['other','기타']]) {
    const option = el('option', '', text)
    option.value = value
    select.append(option)
  }
  label.append(select)
  const note = field('추가 설명 (선택)', { area: true, max: 500 })
  const send = el('button', 'button', '신고 접수')
  send.type = 'submit'
  const error = errorNote()
  form.append(label, note.label, send, error)
  details.append(form)
  content.append(details, link('공개 목록', '/public'))
  root.append(content)
  let requestId = crypto.randomUUID()
  form.addEventListener('input', () => { requestId = crypto.randomUUID() })
  form.addEventListener('submit', async event => {
    event.preventDefault()
    send.disabled = true
    const payload = { category: select.value, request_id: requestId }
    if (note.input.value.trim()) payload.note = note.input.value
    try {
      await api('/p/' + id + '/reports', 'POST', payload)
      const status = el('p', '', '신고를 접수했어요.')
      status.setAttribute('role', 'status')
      form.replaceChildren(status)
    } catch (failure) {
      error.textContent = failure.message
      send.disabled = false
    }
  })
}

function longTermWithdrawal(base) {
  const controls = el('details')
  const content = el('div')
  const feedback = errorNote()
  feedback.setAttribute('role', 'status')
  const issue = action('장기 철회 코드 발급', async () => {
    issue.disabled = true
    feedback.textContent = ''
    try {
      const result = await api(base + '/publication/recovery/issue', 'POST', { long_term: true })
      const display = field('보관할 장기 철회 코드', { value: result.recovery_code })
      display.input.readOnly = true
      const saved = field('저장한 코드 다시 입력', { max: 43 })
      saved.input.autocomplete = 'off'
      saved.input.spellcheck = false
      const confirm = action('코드 저장 확인', async () => {
        confirm.disabled = true
        try {
          await api(base + '/publication/recovery/confirm', 'POST', { recovery_code: saved.input.value.trim() })
          content.replaceChildren()
          feedback.textContent = '장기 철회 코드가 활성화됐어요.'
          issue.focus()
        } catch (failure) { feedback.textContent = failure.message }
        finally { confirm.disabled = false }
      })
      content.replaceChildren(display.label, el('p', '', '이 화면 주소와 코드를 함께 저장하세요. 10분 안에 저장을 확인해 주세요.'),
        saved.label, confirm)
      display.input.focus()
      display.input.select()
    } catch (failure) { feedback.textContent = failure.message }
    finally { issue.disabled = false }
  }, true)
  controls.append(el('summary', '', '장기 철회 코드'),
    el('p', '', '게시 중인 판결을 나중에 새 브라우저에서도 내릴 수 있어요.'), issue, content, feedback)
  return controls
}

export async function showPublicPublication(root, base, caseId) {
  const error = errorNote()
  let limited = false
  let initialTitle
  let initialVerdict
  try {
    const room = await api(base)
    initialTitle = room.title
    const evaluation = await api(base + '/verdict')
    initialVerdict = evaluation.verdict
  } catch (failure) {
    if (![401,404].includes(failure.status)) throw failure
    limited = true
  }
  const get = () => api(base + '/publication')
  async function draw() {
    root.replaceChildren()
    heading(root, '이 판결을 공개할까요?', '공개 미리보기', '같은 공개본에 A와 B가 모두 동의하면 게시돼요.')
    const panel = el('section', 'panel')
    root.append(panel)
    const recovery = el('details')
    recovery.append(el('summary', '', '관리 복구 코드가 있어요'))
    const code = field('관리 복구 코드 또는 장기 철회 코드', { max: 43 })
    code.input.autocomplete = 'off'
    code.input.spellcheck = false
    recovery.append(code.label, action('관리 복구', async () => {
      try {
        await api(base + '/publication/recovery/redeem', 'POST', { recovery_code: code.input.value.trim() })
        limited = true
        await draw()
      } catch (failure) { error.textContent = failure.message }
    }))
    let data
    try { data = await get() }
    catch (failure) {
      if (![401,404].includes(failure.status)) throw failure
      panel.append(el('p', '', '이 사건의 참가 권한이나 관리 복구 코드가 필요해요.'), recovery, error)
      return
    }
    const message = el('p', 'publication-status', publicationLabels[data.status])
    message.setAttribute('role', 'status')
    panel.append(message, error)
    if (data.preview) panel.append(previewBox(data.preview))
    const actions = el('div', 'actions')
    if (!limited && data.consents && data.preview) {
      const consents = el('div', 'consent-status')
      consents.append(el('p', '', 'A 동의 · ' + (data.consents.A ? '완료' : '대기')),
        el('p', '', 'B 동의 · ' + (data.consents.B ? '완료' : '대기')))
      panel.append(consents)
    }
    async function change(path, method, body) {
      try { await api(base + path, method, body); await draw() }
      catch (failure) { error.textContent = failure.message }
    }
    if (!limited && data.status === 'awaiting_consent') {
      actions.append(action('이 공개본에 동의', () => change('/publication/consent/me', 'PUT', {
        revision_id: data.revision_id, request_id: crypto.randomUUID()
      })), action('동의 상태 새로고침', draw, true))
    }
    if (data.public_id) actions.append(link('공개 판결 열기', '/p/' + data.public_id))
    if (['published','awaiting_consent'].includes(data.status)) {
      const confirm = el('details')
      confirm.append(el('summary', '', '공개 철회'), el('p', '', '공개 목록과 기존 주소가 닫혀요.'),
        action('공개본 내리기', () => change('/publication/withdraw', 'POST', {
          revision_id: data.revision_id, request_id: crypto.randomUUID()
        })))
      panel.append(confirm)
    }
    if (!limited && data.revision_id) {
      const secret = el('div')
      actions.append(action('관리 복구 코드 발급', async () => {
        try {
          const result = await api(base + '/publication/recovery/issue', 'POST', {})
          const display = field('한 번 사용할 본인 철회 코드', { value: result.recovery_code })
          display.input.readOnly = true
          secret.replaceChildren(display.label, el('p', '', '10분 안에 한 번 사용할 수 있어요.'))
        } catch (failure) { error.textContent = failure.message }
      }, true))
      panel.append(secret, recovery)
    }
    if (!limited && ['published','awaiting_consent'].includes(data.status)) panel.append(longTermWithdrawal(base))
    panel.append(actions)
    if (!limited && initialVerdict) {
      const editor = revisionForm(data.preview, initialTitle, initialVerdict, async payload => {
        await change('/publication/revisions', 'POST',
          { ...payload, request_id: crypto.randomUUID(), expected_revision_id: data.revision_id })
      })
      panel.append(editor)
    }
    panel.append(link('판결문으로', '/?case=' + caseId), link('공개 목록', '/public'))
  }
  await draw()
}

function revisionForm(preview, initialTitle, verdict, save) {
  const editor = el('details')
  editor.open = !preview
  editor.append(el('summary', '', preview ? '공개본 수정' : '공개본 작성'))
  const form = el('form', 'publication-editor')
  const title = field('공개 제목', { value: preview?.title ?? initialTitle, max: 100, required: true })
  const a = field('A 별칭', { value: preview?.aliases.a ?? '청록', max: 24, required: true })
  const b = field('B 별칭', { value: preview?.aliases.b ?? '주홍', max: 24, required: true })
  const summary = field('공개 요약', { value: preview?.summary, area: true, max: 500, required: true })
  form.append(title.label, a.label, b.label, summary.label)
  const refs = [...new Set(verdict.issues.flatMap(item => item.ref_ids))]
  const excerpts = new Map()
  if (refs.length) {
    const group = el('fieldset')
    group.append(el('legend', '', '개인정보를 가린 발췌 (최대 6개)'))
    for (const ref of refs) {
      const old = preview?.excerpts?.find(excerpt => excerpt.source_ref_id === ref)
      const value = field('근거 ' + ref + '에서 공개할 문장', { value: old?.text, max: 200 })
      excerpts.set(ref, value.input)
      group.append(value.label)
    }
    form.append(group)
  }
  const saveButton = el('button','button', '공개본 저장')
  saveButton.type = 'submit'
  const warning = errorNote()
  form.append(saveButton, warning)
  form.addEventListener('submit', async event => {
    event.preventDefault()
    const selected = [...excerpts].filter(([, node]) => node.value.trim())
      .map(([ref, node]) => ({ source_ref_id: ref, text: node.value }))
    if (selected.length > 6) {
      warning.textContent = '발췌는 최대 6개를 골라 주세요.'
      return
    }
    saveButton.disabled = true
    try { await save({ title: title.input.value, aliases: { a: a.input.value, b: b.input.value },
      summary: summary.input.value, excerpts: selected }) }
    finally { saveButton.disabled = false }
  })
  editor.append(form)
  return editor
}
