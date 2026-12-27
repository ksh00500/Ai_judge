// Recorded demonstration rounds. Choosing a side never posts a vote or calls the game API.
const rounds = [
  {
    title: '내 톡만 일부러 씹은 거 맞지?',
    lines: [
      '단톡엔 답하면서 내 갠톡은 읽고 답 안 했잖아. 나한테 뭐 삐졌지?',
      '버스에서 톡 몰아서 보다가 답장 까먹은 거야. 너한테 삐진 거 없어.'
    ],
    scoreA: 42,
    keyLine: 1,
    reason: '단톡에만 답하면 서운할 만하죠. 그래도 일부러 피했다고 단정할 순 없어요. 답장을 잊은 상황을 구체적으로 설명한 B가 조금 앞섰어요.'
  },
  {
    title: '같이 찍은 사진, 친한 친구만 보는 스토리엔 올려도 돼?',
    common: '둘이 합의한 내용은 ‘어디에도 올리지 않기’. B는 친한 친구만 보는 스토리에 사진을 올렸어요.',
    lines: [
      '우리 찍기만 하고 올리진 말자고 했잖아. 친친도 올린 건 올린 거지.',
      '아니 모르는 사람한테 보이는 것도 아니고 우리랑 다 친한 애들만 보는데 뭐 어때.'
    ],
    scoreA: 90,
    keyLine: 0,
    reason: '둘은 사진을 어디에도 올리지 않기로 했어요. 보는 사람이 몇 명이든 스토리도 게시물이라는 A의 말이 더 설득력 있었어요.'
  },
  {
    title: '게임 진 게 마지막에 먼저 죽은 애 탓이야?',
    lines: [
      '너 마지막에 혼자 들어가서 죽었잖아. 너 땜에 진 거임.',
      '아니 네가 지금 들어가자고 콜했잖아. 그래서 들어간 건데?',
      '아 몰라 암튼 네가 먼저 죽어서 진 거라고.',
      '그전부터 우리 계속 밀렸는데 그걸 다 내 탓으로 돌리냐.'
    ],
    scoreA: 42,
    keyLine: 1,
    reason: 'B는 들어가라는 말을 들었고 그전부터 팀이 밀렸다고 했어요. 실제 패인은 알 수 없지만, 한 명 탓이라는 주장엔 구체적으로 답했어요.'
  },
  {
    title: '탕수육은 부먹이야, 찍먹이야?',
    lines: [
      '난 부먹이지. 소스가 배서 촉촉한 게 좋음 ㅋㅋ',
      '난 찍먹. 끝까지 바삭한 게 좋단 말이야.'
    ],
    scoreA: 50,
    reason: '촉촉한 게 좋다는 A도, 바삭한 게 좋다는 B도 식감을 이유로 들었어요. 둘 다 자기 취향을 잘 설명해서 이번엔 동점이에요.'
  }
]

const judgeQuotes = [
  '제출된 자료를 바탕으로 판단한 내용을 알려드려요.',
  '접수된 기록을 확인했어요. 결과부터 볼게요.',
  '남은 단서를 대조했어요. 확인한 사실부터 짚어볼게요.'
]

const one = selector => document.querySelector(selector)
const many = selector => [...document.querySelectorAll(selector)]
const menu = one('#menu')
const nav = one('#nav')

function showMenu(open) {
  menu.setAttribute('aria-expanded', String(open))
  menu.setAttribute('aria-label', open ? '메뉴 닫기' : '메뉴 열기')
  nav.classList.toggle('open', open)
}

menu.addEventListener('click', () => {
  const open = !nav.classList.contains('open')
  showMenu(open)
  if (open) nav.querySelector('a').focus({ preventScroll: true })
})
document.addEventListener('click', event => {
  if (!menu.contains(event.target)) showMenu(false)
})
document.addEventListener('focusin', event => {
  if (!nav.contains(event.target) && !menu.contains(event.target)) showMenu(false)
})
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && nav.classList.contains('open')) {
    showMenu(false)
    menu.focus()
  }
})
matchMedia('(max-width: 800px)').addEventListener('change', () => showMenu(false))

function picker(selector, select) {
  const items = many(selector)
  items.forEach((item, index) => {
    item.addEventListener('click', () => {
      items.forEach(button => button.setAttribute('aria-pressed', String(button === item)))
      select(item, index)
    })
  })
}

picker('[data-step]', (_, index) => {
  many('.screenshot img').forEach((image, n) => {
    image.hidden = n !== index
  })
})

picker('[data-judge]', (judge, index) => {
  const line = one('#line')
  line.style.setProperty('--pointer', ['13%', '46%', '80%'][index])
  line.style.setProperty('--c', getComputedStyle(judge).getPropertyValue('--c'))
  one('.speaker').textContent = judge.textContent.trim()
  one('#line p').textContent = '“' + judgeQuotes[index] + '”'
})

for (const dialog of many('dialog')) {
  dialog.querySelector('.x').addEventListener('click', () => dialog.close())
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close()
  })
}

const film = one('#film')
const video = one('video')
one('.movie').addEventListener('click', () => {
  one('.video-error').hidden = true
  film.showModal()
  video.src = 'media/intro.mp4'
  // Native controls stay available if the device requires a second play gesture.
  video.play().catch(() => {})
})
video.addEventListener('error', () => {
  if (film.open) one('.video-error').hidden = false
})
film.addEventListener('close', () => {
  video.pause()
  video.removeAttribute('src')
  video.load()
})

const match = one('#match')
const chat = one('#conversation')
const result = one('#result')
const labels = { A: 'A 쪽', tie: '동점', B: 'B 쪽' }
let current = 0

function showConversation(index) {
  current = index
  const round = rounds[index]
  one('.brief').className = 'brief theme-' + (index + 1)
  one('#case-no').textContent = 'CASE 0' + (index + 1)
  one('#topic').textContent = round.title
  one('#context').hidden = !round.common
  one('#context').textContent = round.common || ''
  one('#chats').replaceChildren(...round.lines.map((text, i) => {
    const bubble = document.createElement('p')
    const side = i % 2 === 0 ? 'a' : 'b'
    bubble.className = 'chat ' + side
    bubble.textContent = text
    return bubble
  }))
  result.hidden = true
  chat.hidden = false
  if (!match.open) match.showModal()
  else one('#match .x').focus({ preventScroll: true })
  match.scrollTop = 0
}

function showVerdict(choice) {
  const { scoreA, lines, keyLine, reason } = rounds[current]
  const winner = scoreA === 50 ? 'tie' : scoreA > 50 ? 'A' : 'B'
  chat.hidden = true
  result.hidden = false
  one('#my-pick').textContent = '내 선택은 ' + labels[choice] + ' · ' +
    (choice === winner ? 'AI도 같은 생각이에요!' : 'AI는 조금 다르게 봤어요.')
  one('#verdict').textContent = 'AI 판결 · ' + labels[winner] + (winner === 'tie' ? '' : ' 우세')
  one('.score-a').textContent = scoreA
  one('.score-b').textContent = 100 - scoreA
  one('.gauge span').style.width = scoreA + '%'
  one('.why').textContent = reason
  one('#decisive').hidden = keyLine === undefined
  if (keyLine !== undefined) {
    const side = keyLine % 2 === 0 ? 'A' : 'B'
    one('#decisive').style.setProperty('--side', side === 'A' ? 'var(--mint)' : 'var(--red)')
    one('#decisive span').textContent = side + ' “' + lines[keyLine] + '”'
  }
  match.scrollTop = 0
  one('#verdict').focus({ preventScroll: true })
}

many('[data-case]').forEach(button => button.addEventListener('click', () => {
  showConversation(Number(button.dataset.case))
}))
many('[data-choice]').forEach(button => button.addEventListener('click', () => {
  showVerdict(button.dataset.choice)
}))
one('#again').addEventListener('click', () => showConversation(current))
one('#next').addEventListener('click', () => showConversation((current + 1) % rounds.length))
