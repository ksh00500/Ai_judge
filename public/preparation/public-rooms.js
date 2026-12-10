import { action, el, errorNote } from './public-kit.js'

export function showPublicRooms({ listRooms, joinRoom, createForm }) {
  const panel = el('section', 'waiting-rooms')
  const title = el('h2', '', '공개 대기방')
  title.id = 'waiting-rooms-title'
  panel.setAttribute('aria-labelledby', title.id)
  const header = el('div', 'waiting-rooms-header')
  const controls = el('div', 'waiting-rooms-controls')
  const refresh = action('새로고침', () => void load(true), true)
  controls.append(refresh, action('새 공방 열기', createForm))
  header.append(title, controls)

  const status = el('p', 'waiting-rooms-status', '공개 방을 불러오는 중이에요.')
  status.setAttribute('role', 'status')
  const error = errorNote()
  const list = el('ul', 'waiting-room-list')
  panel.append(header, status, error, list)

  let loading = false
  let joining = false
  let stopped = false
  let loaded = false
  let listFailed = false
  let signature
  let revision = 0
  const timer = setInterval(() => {
    if (panel.isConnected && !document.hidden) void load()
  }, 10_000)

  function setStatus(message) {
    if (status.textContent !== message) status.textContent = message
  }

  function render(rooms) {
    const next = JSON.stringify(rooms)
    if (next === signature) return
    signature = next
    const focusId = list.contains(document.activeElement) ? document.activeElement.dataset.room : null
    const items = rooms.map(({ case_id: id, title }) => {
      const item = el('li')
      const button = el('button', 'waiting-room')
      button.type = 'button'
      button.dataset.room = id
      button.setAttribute('aria-label', '입장: ' + title)
      button.append(el('span', 'waiting-room-topic', title), el('span', 'waiting-room-join', '입장'))
      button.addEventListener('click', () => void enter(id))
      item.append(button)
      return item
    })
    list.replaceChildren(...items)
    if (focusId) (items.find(item => item.firstChild.dataset.room === focusId)?.firstChild ?? refresh).focus()
  }

  async function load(manual = false) {
    if (loading || joining || stopped) return
    loading = true
    const stamp = revision
    list.setAttribute('aria-busy', 'true')
    refresh.setAttribute('aria-disabled', 'true')
    if (manual) {
      error.textContent = ''
      setStatus('공개 방을 새로고침하는 중이에요.')
    }
    try {
      const { rooms } = await listRooms()
      if (stamp !== revision || stopped) return
      loaded = true
      if (listFailed) error.textContent = ''
      listFailed = false
      render(rooms)
      setStatus(rooms.length ? '공방을 선택하면 바로 입장해요.' :
        '지금 입장할 수 있는 공개 방이 없어요. 새 공방을 열어 보세요.')
    } catch (failure) {
      if (stamp !== revision || stopped) return
      if (!loaded || manual) {
        listFailed = true
        setStatus('공개 방을 불러오지 못했어요.')
        error.textContent = failure.message
      }
    } finally {
      loading = false
      list.removeAttribute('aria-busy')
      refresh.removeAttribute('aria-disabled')
      if (stamp !== revision && !joining && !stopped) void load()
    }
  }

  async function enter(id) {
    if (joining || stopped) return
    joining = true
    revision += 1
    listFailed = false
    error.textContent = ''
    setStatus('공방에 입장하는 중이에요.')
    for (const button of list.querySelectorAll('button')) button.setAttribute('aria-disabled', 'true')
    let joined = false
    try {
      await joinRoom(id)
      joined = true
    } catch (failure) {
      error.textContent = [404, 409].includes(failure.status)
        ? '공방이 닫혔거나 다른 참가자가 먼저 입장했어요.'
        : failure.message
    } finally {
      if (!joined) {
        joining = false
        for (const button of list.querySelectorAll('button')) button.removeAttribute('aria-disabled')
        setStatus('')
        void load()
      }
    }
  }

  void load()
  return { panel, stop() { stopped = true; clearInterval(timer) } }
}
