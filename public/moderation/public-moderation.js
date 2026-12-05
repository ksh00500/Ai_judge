import { action, api, el, errorNote, field, heading } from '../preparation/public-kit.js'

export function showModeration(root) {
  root.replaceChildren()
  heading(root, '신고 검토', '운영')
  const panel = el('section', 'panel')
  const credential = field('운영 검수 키', { required: true })
  credential.input.type = 'password'
  credential.input.autocomplete = 'off'
  const error = errorNote()
  const list = el('div', 'moderation-list')
  let token
  let cursor
  const more = action('신고 더 보기', () => load(true), true)
  more.hidden = true
  async function load(append = false, quiet = false) {
    error.textContent = ''
    if (!append) {
      cursor = null
      list.replaceChildren()
      more.hidden = true
    }
    try {
      const data = await api('/moderation/reports?status=pending' +
        (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), 'GET', null, token)
      if (!token) form.hidden = true
      if (!append && !data.items.length) list.append(el('p', '', '검토할 신고가 없어요.'))
      for (const item of data.items) {
        const card = el('article', 'block')
        card.append(el('h2', '', '신고 · ' + ({ privacy:'개인정보',abuse:'불쾌한 내용',other:'기타' }[item.category] ?? item.category)),
          el('p', '', item.note ?? '추가 설명 없음'),
          el('p', '', '대상 공개 개정 ' + item.revision_id),
          el('p', '', '대상 공개 상태 ' + ({ published:'게시 중',withdrawn:'철회됨',moderation_hidden:'중단됨' }[item.publication_status] ?? '현재 개정 아님')))
        const reason = field('처리 이유', { max: 500, required: true })
        const actions = el('div', 'actions')
        async function decide(actionName) {
          error.textContent = ''
          if (!reason.input.reportValidity()) return
          try {
            await api('/moderation/reports/' + item.report_id + '/decisions','POST', {
              expected_version: item.version, reason: reason.input.value, action: actionName, request_id: crypto.randomUUID()
            }, token)
            await load()
            error.textContent = '신고 처리를 기록했어요.'
          } catch (failure) { error.textContent = failure.message }
        }
        actions.append(action('게시 중단', () => decide('hide')), action('신고 종결', () => decide('dismiss'), true))
        card.append(reason.label, actions)
        list.append(card)
      }
      cursor = data.next_cursor
      more.hidden = !cursor
    } catch (failure) {
      if (!quiet) error.textContent = failure.message
    }
  }
  const form = el('form')
  const submit = el('button', 'button', '신고 목록 열기')
  submit.type = 'submit'
  form.append(credential.label, submit)
  form.addEventListener('submit', event => {
    event.preventDefault()
    token = credential.input.value
    credential.input.value = ''
    void load()
  })
  panel.append(form, error, list, more)
  root.append(panel)
  void load(false, true)
}
