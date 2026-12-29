import { action, el, errorNote, field, heading, judgeImage, judgeNames, link } from './public-kit.js'
import { picker } from './public-picker.js'
import { showPublicRooms } from './public-rooms.js'

const roundOptions = [60, 120, 180, 240, 300]
const roundLabel = seconds => seconds % 60 === 0 ? `${seconds / 60}분` : `${seconds}초`

function roundSetting(seconds, host, member) {
  if (!host) {
    const display = el('p', 'field', '공방 시간 ')
    display.append(el('strong', '', roundLabel(seconds)))
    return { content: display }
  }
  if (member) {
    const content = el('div', 'field round-choice', '공방 시간')
    const select = picker('공방 시간', 'clock', roundOptions.map(n => [n, roundLabel(n)]), seconds)
    content.append(select)
    return { content, select }
  }
  const label = el('label', 'field', '공방 시간')
  const select = el('select', 'fill')
  for (const duration of roundOptions) {
    const option = el('option', '', roundLabel(duration))
    option.value = String(duration)
    select.append(option)
  }
  select.value = String(seconds)
  label.append(select)
  return { content: label, select }
}

function radios(chosen, locked) {
  const box = el('fieldset')
  box.append(el('legend', '', '이번 판의 판사'))
  const list = el('div', 'judges')
  for (const [id, name] of Object.entries(judgeNames)) {
    const label = el('label', 'judge-option')
    const radio = el('input')
    radio.type = 'radio'
    radio.name = 'judge'
    radio.value = id
    radio.checked = chosen === id
    radio.disabled = locked
    label.append(radio, judgeImage(id), el('span', '', name))
    list.append(label)
  }
  box.append(list)
  return box
}

export function showPublicSetup(root, { room, create, patch, invite, confirm, ready, openingDraft, editOpening,
  listRooms, joinRoom, member, joinCode, leave }) {
  root.replaceChildren()
  const prep = room?.preparation
  const host = !room || room.my_side === 'A'
  const seconds = room ? prep.round_seconds ?? 60 : 180
  const round = roundSetting(seconds, host, member)
  if (!member || room) heading(root, room ? room.title : '친구와 한 판 열기', room ? '공방 준비' : '',
    room ? `두 사람이 첫 의견을 보내면 ${roundLabel(seconds)} 공방이 시작돼요.` :
      '대기 중인 공방에 입장하거나 새로운 공방을 열어요.', false)
  const form = el('form', 'two-col lobby')
  const roster = el('section', 'panel lobby-roster')
  roster.append(radios(prep?.judge_style ?? 'standard', !host))
  const content = el('section', 'panel lobby-entry')
  if (!room) content.append(el('h2', '', '어떤 걸로 붙을까요?'))
  const title = field('공방 주제', { value: prep?.title, max: 100, required: true })
  title.input.disabled = !host
  content.append(title.label)
  const visibility = el('input')
  visibility.type = 'checkbox'
  if (!room) {
    const examples = el('div', 'actions')
    for (const sample of ['피자 마지막 조각', '간식 보관 장소', '약속 시간']) {
      examples.append(action(sample, () => { title.input.value = sample; title.input.focus() }, true))
    }
    content.append(examples)
    const option = el('label', 'room-visibility')
    const detail = el('span', 'room-visibility-detail')
    const help = el('small', 'room-visibility-help', '공개 목록에 주제가 표시돼요.')
    help.id = 'room-visibility-help'
    detail.append(el('strong', '', '공개 방으로 열기'), help)
    visibility.setAttribute('aria-label', '공개 방으로 열기')
    visibility.setAttribute('aria-describedby', help.id)
    option.append(visibility, detail)
    content.append(option)
  }
  content.append(round.content)
  const error = errorNote()
  const shared = field('둘 다 인정하는 내용', { area: true, value: prep?.common_text, max: 4000 })
  const opinion = field('제3자 의견', { area: true, value: prep?.third_party?.text, max: 4000 })
  const relationship = field('제3자와의 관계', { value: prep?.third_party?.author_relationship, max: 100 })
  const opening = room && field('내 첫 의견', { area: true, max: 2000,
    value: openingDraft ?? room.my_opening_text ?? '' })
  const buttons = el('div', 'actions')
  let updateReady
  if (room) {
    const extra = el('details')
    extra.open = Boolean(prep.common_text || prep.third_party)
    extra.append(el('summary', '', '참고 자료 추가 (선택)'), opinion.label, relationship.label, shared.label)
    content.append(extra)
    if (prep.common_text) {
      const mine = prep.confirmed[room.my_side]
      const check = action(mine ? '내 확인 취소' : '공동 문구에 동의', () =>
        perform(() => confirm(prep.common_revision, !mine)), true)
      const status = el('p', '', '공동 문구 · A ' + (prep.confirmed.A ? '확인' : '대기') +
        ' / B ' + (prep.confirmed.B ? '확인' : '대기'))
      content.append(status, check)
    }
    if (host && !room.b_joined) {
      if (room.listed_publicly) content.append(el('p', 'room-listing-note', '공개 방 목록에 표시 중'))
      const share = el('div', 'invite-details')
      buttons.append(action('친구 초대 링크 만들기', () => perform(async () => {
        const { url, code } = await invite()
        const input = field('친구에게 보낼 주소', { value: url })
        input.input.readOnly = true
        share.replaceChildren(input.label, action('링크 복사', async () => {
          try { await navigator.clipboard.writeText(url) }
          catch { input.input.select() }
        }, true))
        if (code) {
          const ticket = el('div', 'room-code-ticket', '방 코드')
          ticket.append(el('strong', '', code), el('small', '', '한 시간 동안 유효해요. 새로 만들면 이전 초대는 만료돼요.'))
          share.prepend(ticket)
        }
      }), true))
      content.append(share)
    }
    const sent = prep.ready[room.my_side]
    opening.input.readOnly = sent
    opening.input.addEventListener('input', () => editOpening?.(opening.input.value))
    const readyStatus = el('p')
    readyStatus.setAttribute('role', 'status')
    updateReady = flags => {
      const text = 'A ' + (flags.A ? '첫 의견 접수' : '대기') +
        ' / B ' + (room.b_joined ? flags.B ? '첫 의견 접수' : '대기' : '참가 대기')
      if (readyStatus.textContent !== text) readyStatus.textContent = text
    }
    updateReady(prep.ready)
    content.append(opening.label, readyStatus)
    const useExtra = member?.account?.free === 0
    if (member && !sent) content.append(el('p', 'room-listing-note', useExtra
      ? '두 사람의 첫 의견이 모이면 추가 참여권 1장을 사용해요.'
      : '두 사람의 첫 의견이 모이면 무료 참여권 1장을 사용해요.'))
    const readyLabel = useExtra ? '첫 의견 보내기 · 추가 참여권 1장 사용' : '첫 의견 보내기'
    buttons.append(action(sent ? '첫 의견 취소' : readyLabel, () => perform(async () => {
      if (form.dataset.dirty === '1') {
        error.textContent = '바꾼 내용을 먼저 저장해 주세요.'
        return
      }
      if (!sent && !opening.input.value.trim()) {
        error.textContent = '첫 의견을 입력해 주세요.'
        opening.input.focus()
        return
      }
      await ready(prep.revision, !sent, opening.input.value, useExtra)
    })))
    if (member) buttons.append(action('대기방 나가기', () => {
      const message = host ? '공방을 닫고 나갈까요? 참여권은 차감되지 않아요.' : '준비를 취소하고 나갈까요?'
      if (window.confirm(message)) void perform(leave)
    }, true))
  }
  const submit = el('button', 'button' + (room ? ' secondary' : ''), room ? '준비 내용 저장' : '방 만들기')
  submit.type = 'submit'
  buttons.prepend(submit)
  content.append(buttons, error)
  if (!member || room) content.append(link('공개 판결 보기', '/public'))
  form.append(roster, content)
  const directory = !room && (member
    ? member.lobby({ root, listRooms, joinRoom, joinCode, form, title: title.input, visibility, duration: round.select })
    : showPublicRooms({ listRooms, joinRoom, createForm: () => title.input.focus() }))
  if (!member || room) {
    if (directory) root.append(directory.panel)
    root.append(form)
  }

  let busy = false
  async function perform(work) {
    if (busy) return
    busy = true
    submit.disabled = true
    error.textContent = ''
    try { await work() } catch (failure) { error.textContent = failure.message }
    finally { busy = false; submit.disabled = false }
  }
  form.addEventListener('input', event => {
    if (event.target !== opening?.input) form.dataset.dirty = '1'
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    void perform(async () => {
      const judge = new FormData(form).get('judge')
      const duration = Number(round.select?.value ?? seconds)
      if (!room) {
        if (member && !member.canPlay({ create: { title: title.input.value, judge, listed: visibility.checked, duration } })) return
        await create(title.input.value, judge || 'standard', visibility.checked, duration)
        return
      }
      const input = { expected_revision: prep.revision }
      if (host && title.input.value !== prep.title) input.title = title.input.value
      if (host && judge && judge !== prep.judge_style) input.judge_style = judge
      if (host && duration !== seconds) input.round_seconds = duration
      if (shared.input.value !== (prep.common_text ?? '')) input.common_text = shared.input.value || null
      if (opinion.input.value !== (prep.third_party?.text ?? '') ||
          relationship.input.value !== (prep.third_party?.author_relationship ?? '')) {
        if (opinion.input.value.trim() && !relationship.input.value.trim()) {
          error.textContent = '제3자와의 관계를 알려 주세요.'
          relationship.input.focus()
          return
        }
        input.third_party = opinion.input.value.trim()
          ? { text: opinion.input.value, author_relationship: relationship.input.value } : null
      }
      await patch(input)
      form.dataset.dirty = '0'
    })
  })
  return { dirty: () => form.dataset.dirty === '1', stop: () => directory?.stop(), updateReady }
}
