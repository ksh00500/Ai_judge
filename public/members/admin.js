import { action, api, dialog, el, errorNote, field, link } from '../preparation/public-kit.js'
import { balance, kst, ledger } from './member.js'

function block(title) {
  const panel = el('section', 'panel')
  panel.append(el('h2', '', title))
  return panel
}

function row(...items) {
  const line = el('div', 'admin-row')
  line.append(...items)
  return line
}

function editor(label, work) {
  const form = el('form', 'admin-editor')
  const error = errorNote()
  const submit = el('button', 'button', label)
  submit.type = 'submit'
  let requestId = crypto.randomUUID()
  form.addEventListener('input', () => { requestId = crypto.randomUUID() })
  form.addEventListener('submit', async event => {
    event.preventDefault()
    if (submit.disabled) return
    submit.disabled = true
    error.textContent = ''
    try { await work(requestId) }
    catch (failure) { error.textContent = failure.message }
    finally { submit.disabled = false }
  })
  return { form, error, submit }
}

function reasonDialog(title, description, work, amount) {
  const reason = field('변경 사유', { required: true, max: 150 })
  const { form, submit, error } = editor('변경 적용', async requestId => {
    if (amount && !Number(amount.input.value)) throw new Error('0을 제외한 장수를 입력하세요.')
    await work(reason.input.value.trim(), requestId)
    form.closest('dialog')?.close()
  })
  form.append(el('p', '', description))
  if (amount) form.append(amount.label)
  form.append(reason.label, error, submit)
  dialog(title, form)
  const firstField = amount || reason
  firstField.input.focus()
}

function numeric(label, value, min, max) {
  const number = field(label, { required: true, value })
  Object.assign(number.input, { type: 'number', min, max, step: 1 })
  return number
}

function campaignsEditor(reload) {
  const panel = block('쿠폰 발급')
  const name = field('캠페인 이름', { max: 60, required: true })
  const kind = el('select', 'fill')
  kind.append(new Option('공용 행사 코드', 'shared'), new Option('개별 일회용 코드', 'individual'))
  const type = el('label', 'field', '코드 유형')
  type.append(kind)
  const code = field('공용 코드 (선택)', { max: 32 })
  code.input.placeholder = '비워 두면 자동 생성'
  code.input.pattern = '[A-Za-z0-9]{6,32}'
  code.input.title = '영문과 숫자 6~32자리'
  const tickets = numeric('한 명당 지급 장수', 3, 1, 100)
  const capacity = numeric('최대 등록 인원', 1, 1, 1000)
  const start = field('등록 시작 (비우면 즉시)')
  const end = field('등록 마감', { required: true })
  start.input.type = end.input.type = 'datetime-local'
  const total = el('strong', 'issue-total')
  function calculate() {
    code.input.disabled = code.label.hidden = kind.value !== 'shared'
    total.textContent = '최대 ' + (Number(tickets.input.value) * Number(capacity.input.value)).toLocaleString('ko-KR') + '장 지급'
  }
  const { form, submit, error } = editor('쿠폰 발급하기', async requestId => {
    const payload = { request_id: requestId, name: name.input.value.trim(), kind: kind.value,
      tickets: Number(tickets.input.value), capacity: Number(capacity.input.value),
      expires_at: new Date(end.input.value).toISOString() }
    if (start.input.value) payload.starts_at = new Date(start.input.value).toISOString()
    if (!code.input.disabled && code.input.value.trim()) payload.code = code.input.value.trim().toUpperCase()
    if (!window.confirm(payload.name + ' · ' + total.textContent + ' 조건으로 발급할까요?')) return
    const result = await api('/admin/coupons', 'POST', payload)
    const issued = field('발급 코드', { area: true, value: result.codes.join('\n') })
    issued.input.readOnly = true
    const body = el('div')
    const copy = action('모두 복사', async () => {
      try { await navigator.clipboard.writeText(issued.input.value); copy.textContent = '복사했어요' }
      catch { issued.input.select() }
    })
    body.append(el('p', '', '이 창을 닫으면 코드를 다시 볼 수 없어요. 지금 복사해 안전하게 보관하세요.'), issued.label, copy)
    form.reset()
    dialog('쿠폰 발급 완료', body)
    void reload()
  })
  form.append(name.label, type, code.label, el('p', '', '공용 코드는 영문·숫자 6~32자리이며 캠페인 이름에는 넣지 마세요.'),
    row(tickets.label, capacity.label), start.label, end.label, el('small', '', '등록 시각은 이 기기의 시간대 기준입니다.'),
    total, error, submit)
  form.addEventListener('input', calculate)
  calculate()
  panel.append(form)
  return panel
}

function memberSearch(reload) {
  const panel = block('회원 관리')
  const q = field('닉네임 또는 계정 ID', { max: 64 })
  const list = el('div')
  const { form, submit, error } = editor('회원 검색', async () => {
    const { members } = await api('/admin/members?q=' + encodeURIComponent(q.input.value.trim()))
    list.replaceChildren()
    if (!members.length) list.append(el('p', '', '일치하는 계정이 없습니다.'))
    for (const member of members) {
      const detail = action('내역', async () => {
        detail.disabled = true
        try { dialog(member.nickname + ' · 이용 내역', ledger(await api('/admin/history?id=' + encodeURIComponent(member.id)))) }
        catch (failure) { error.textContent = failure.message }
        finally { detail.disabled = false }
      }, true)
      const adjust = action('정정', () => {
        const amount = numeric('정정 장수 (지급은 양수, 회수는 음수)', '', -100, 100)
        reasonDialog('참여권 정정', member.nickname + ' · ' + balance(member), async (reason, request_id) => {
          await api('/admin/adjust', 'POST', { id: member.id, amount: Number(amount.input.value), reason, request_id })
          void reload()
        }, amount)
      }, true)
      const entry = el('div', 'member-search-result')
      entry.append(el('strong', '', member.nickname), el('small', '', member.id), el('span', '', balance(member)))
      list.append(row(entry, detail, adjust))
    }
  })
  form.append(q.label, submit, error)
  panel.append(form, list)
  return panel
}

export async function showAdmin(root) {
  root.classList.add('admin-page')
  const error = errorNote()
  const panels = el('div', 'admin-grid')
  const reload = action('새로고침', () => void load(), true)
  const header = row(el('h1', '', '운영 관리'), link('신고 관리', '/moderation'), reload)
  root.replaceChildren(header, error, panels)
  async function load() {
    reload.disabled = true
    error.textContent = ''
    try {
      const [summary, { campaigns, audit, next }] = await Promise.all([api('/admin/summary'), api('/admin/coupons')])
      const statistics = el('div', 'admin-statistics')
      for (const [name, value] of [['전체 회원', summary.members + '명'], ['오늘 공방', summary.plays_today + '회'],
        ['오늘 AI 정산액', '$' + Number(summary.cost_today_usd).toFixed(4)]]) {
        const cell = el('div')
        cell.append(el('span', '', name), el('strong', '', value))
        statistics.append(cell)
      }
      const rooms = block('현재 공방')
      const label = summary.paused ? '공방 재개' : '새 공방 중지'
      const maintenance = action(label, () => reasonDialog(label, '진행 중인 공방은 계속됩니다. 새 공방 생성과 입장, 시작에 적용됩니다.',
        async reason => {
          await api('/admin/settings', 'POST', { paused: !summary.paused, reason })
          void load()
        }), true)
      rooms.append(row(el('strong', '', summary.paused ? '신규 참여 중지 중' : '정상 운영'), maintenance))
      if (!summary.rooms.length) rooms.append(el('p', '', '열려 있는 공방이 없습니다.'))
      for (const room of summary.rooms) rooms.append(row(el('span', '', room.title),
        el('small', '', kst(room.created_at)), el('strong', '', room.phase === 'live' ? '진행 중' : '대기')))
      const offers = block('쿠폰 관리')
      if (!campaigns.length) offers.append(el('p', '', '등록된 캠페인이 없습니다.'))
      function addCampaign(campaign) {
        const item = el('article', 'admin-campaign')
        const closed = campaign.stopped_at || Date.parse(campaign.expires_at) <= Date.parse(summary.server_now)
        const stat = campaign.redeemed + '/' + campaign.capacity + '명 등록 · 잔여 ' + (campaign.capacity - campaign.redeemed) + '명'
        item.append(el('strong', '', campaign.name), el('p', '', (campaign.kind === 'shared' ? '공용' : '개별') +
          ' · 1인 ' + campaign.tickets + '장 · ' + stat),
        el('small', '', kst(campaign.starts_at) + ' – ' + kst(campaign.expires_at) + ' (한국 시간)'))
        if (closed) item.append(el('p', '', campaign.stopped_at ? '등록 중지' : '기한 만료'))
        else item.append(action('등록 중지', () => reasonDialog('등록 중지', campaign.name + '의 새 등록만 막습니다.',
          async reason => { await api('/admin/coupons/stop', 'POST', { id: campaign.id, reason }); void load() }), true))
        offers.append(item)
      }
      campaigns.forEach(addCampaign)
      let cursor = next
      const older = action('이전 캠페인 보기', async () => {
        older.disabled = true
        try {
          const result = await api('/admin/coupons?before=' + encodeURIComponent(cursor))
          older.remove()
          result.campaigns.forEach(addCampaign)
          cursor = result.next
          if (cursor) offers.append(older)
        } catch (failure) { error.textContent = failure.message }
        finally { older.disabled = false }
      }, true)
      if (cursor) offers.append(older)
      const records = block('감사 로그')
      if (!audit.length) records.append(el('p', '', '아직 관리자 작업이 없습니다.'))
      const names = { issue: '발급', stop: '중지', adjust: '정정', settings: '운영 설정' }
      for (const event of audit) {
        const item = el('article', 'audit-entry')
        const change = event.before_value == null ? '' : ' · ' + event.before_value + ' → ' + event.after_value
        item.append(el('small', '', kst(event.at) + ' · ' + event.actor),
          el('strong', '', (names[event.action] || event.action) + ' · ' + event.name + change),
          el('span', '', event.reason))
        records.append(item)
      }
      const left = el('div', 'admin-column')
      const right = el('div', 'admin-column')
      left.append(campaignsEditor(load), memberSearch(load), rooms)
      right.append(offers, records)
      panels.replaceChildren(statistics, left, right)
    } catch (failure) { error.textContent = failure.message }
    finally { reload.disabled = false }
  }
  await load()
}
