const screen = document.querySelector('#screen');
const notice = document.querySelector('#notice');
const dialog = document.querySelector('#dialog');
const state = {
  title: '피자 마지막 한 조각',
  judge: 'justice',
  side: 'A',
  consent: { A: false, B: false },
  published: false,
  hasPublicationFlow: false,
  removed: false,
  reportReason: '',
  review: 'normal',
  verdict: 'normal',
  debateDeadline: 0,
  nextReceipt: 5,
  openingPending: false,
  impactShown: false,
  verdictShown: false,
  cards: {
    A: [
      { seq: 1, text: '오늘 저녁 준비랑 뒷정리를 맡았어.' },
      { seq: 3, text: '그래서 마지막 조각은 내가 먹고 싶어.' }
    ],
    B: [
      { seq: 2, text: '나는 아까 치즈 조각을 네게 양보했어.' },
      { seq: 4, text: '그때 마지막 건 내 거라고 했잖아.' }
    ]
  }
};
const judges = {
  justice: ['기본 판사', '먼저 한 양보에 대해 설명한 쪽의 근거가 조금 더 구체적이었어요.', 'B 쪽의 양보 이야기를 살펴봤어요.'],
  gamer: ['방구석 게이머 판사', '이번 판은 먼저 양보한 쪽이 근거 점수에서 한 발 앞섰네요.', 'B 쪽 근거가 한 발 앞섰네요.'],
  detective: ['탐정 판사', '단서는 앞서 양보했던 순간에 있었어요. 그 설명이 조금 더 구체적이었죠.', 'B 쪽에서 먼저 양보했다는 단서를 찾았어요.']
};
const sampleScore = { A: 44, B: 56 };
const views = ['setup', 'arena', 'review', 'verdict', 'consent', 'gallery', 'public', 'moderate'];
let interval;
let currentView;
let beforeDialog;
const escapeText = (value) => String(value).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const button = (label, action, variant = '') => '<button type="button" class="button ' + variant + '" data-action="' + action + '">' + label + '</button>';
const link = (label, id, variant = '') => '<a class="button ' + variant + '" href="#' + id + '">' + label + '</a>';
const clock = (seconds) => '00:' + String(seconds).padStart(2, '0');
const getJudge = () => judges[state.judge][0];
const publicName = () => escapeText(state.title);
const unavailable = () => state.removed || (state.hasPublicationFlow && !state.published);
function heading(title, label, sub='', centered=false) {
  return '<header class="title-row' + (centered ? ' case-title' : '') + '"><div><p class="status">' + label + '</p><h1>' + title + '</h1>' + (sub ? '<p class="subtitle">' + sub + '</p>' : '') + '</div></header>';
}
function openDialog(title, markup, action='') {
  if (!dialog.open) beforeDialog = document.activeElement;
  document.querySelector('#dialog-body').innerHTML = '<h2 id="dialog-title">' + title + '</h2>' + markup + (action ? '<div class="actions">' + action + '</div>' : '');
  if (!dialog.open) dialog.showModal();
}
dialog.addEventListener('close', () => {
  if (beforeDialog?.isConnected) beforeDialog.focus();
});
function requestScreen(id) {
  if (location.hash === '#' + id) render(id);
  else location.hash = id;
}
function setup() {
  return '<div class="boxed">' + heading('친구와 한 판 열기','방 만들기','판사를 고르고, 둘이 다룰 주제를 정해요.') +
    '<div class="two-col lobby"><section class="panel lobby-roster"><fieldset><legend>이번 판의 판사</legend><div class="judges">' +
    Object.entries(judges).map(([id, details]) => '<label class="judge-option"><input type="radio" name="judge" value="' + id + '"' +
    (id === state.judge ? ' checked' : '') + '><img src="../../../../public/assets/' + id + '.png" alt="" width="1024" height="1536"><span>' + details[0] + '</span></label>').join('') +
    '</div></fieldset></section><section class="panel lobby-entry"><h2>어떤 걸로 붙을까요?</h2>' +
    '<label class="field">공방 주제<input class="fill" id="topic" name="topic" autocomplete="off" maxlength="60" value="' + publicName() + '"></label>' +
    '<details><summary>참고 자료 추가 <small>(선택)</small></summary>' +
    '<label class="field">제3자 의견과 관계<textarea class="fill" name="witness" autocomplete="off" rows="2" placeholder="예: 저녁에 함께한 친구가 본 상황"></textarea></label>' +
    '<label class="field">둘 다 인정하는 내용<textarea class="fill" name="common-ground" autocomplete="off" rows="2" placeholder="예: 피자가 한 조각 남았어요."></textarea></label>' +
    button('공동 문구 확인 예시','shared','secondary') + '</details>' +
    '<div class="lobby-start"><p class="quiet">친구가 들어와 둘 다 준비하면 30초 공방이 시작돼요.</p>' + button('두 사람 준비 완료 시연','start') + '</div></section></div></div>';
}
function receiptNumber(seq) {
  return String(seq).padStart(2, '0');
}
function messageButton(side, record, content, variant) {
  return '<button type="button" class="' + variant + '" data-action="message" data-side="' + side +
    '" data-seq="' + record.seq + '">' + content + '</button>';
}
function messageTicket(side, record, fresh = false) {
  const contents = '<span class="ticket-meta"><span class="ticket-number"><span class="speaker-badge">' + side +
    '</span><span>접수 ' +
    receiptNumber(record.seq) + '</span></span><span class="ticket-open">원문 <span aria-hidden="true">›</span></span></span>' +
    '<span class="message-text">' + escapeText(record.text) + '</span>';
  return '<li class="message-row' + (fresh ? ' just-arrived' : '') + '">' +
    messageButton(side, record, contents, 'message-ticket') + '</li>';
}
function sidePanel(side) {
  const isA = side === 'A';
  const mine = side === state.side;
  const messages = state.cards[side];
  const items = messages.map(message => messageTicket(side, message)).join('');
  const actions = mine ? '<form class="composer"><label for="message">내 주장</label><textarea id="message" name="message" autocomplete="off" maxlength="180" rows="2" placeholder="짧게 이유를 적어 보세요…" required></textarea><button class="button" type="submit"><span>문장 보내기</span><span class="send-arrow" aria-hidden="true">↗</span></button></form>'
    : '<p>상대가 보낸 문장을 여기서 읽을 수 있어요.</p>';
  return '<section class="side side-' + side.toLowerCase() + '" aria-label="' + side + ' 참가자">' +
    '<header class="side-head"><span class="stamp" aria-hidden="true">' + side + '</span><div><strong>' + (isA ? 'A 쪽 주장' : 'B 쪽 주장') +
    '</strong><small>' + (mine ? '내 자리' : '상대 자리') + '</small></div></header>' +
    '<p class="log-caption">접수한 문장 <span data-count="' + side + '">' + messages.length + '건</span></p>' +
    '<ul class="messages" id="messages-' + side + '">' + (items || '<li class="empty-log">아직 접수된 문장이 없어요.</li>') + '</ul><div class="side-footer">' + actions + '</div></section>';
}
function tray(side) {
  const items = state.cards[side];
  const latest = items.at(-1);
  const papers = items.slice(-3,-1).map(() => '<span class="note-card back" aria-hidden="true"></span>').join('');
  const top = latest ? messageButton(side, latest,
    '<span class="note-mark">' + side + ' <span class="sr-only">접수 </span>' + receiptNumber(latest.seq) + '</span>' +
    '<span class="note-copy">' + escapeText(latest.text) + '</span>', 'note-card front') : '';
  return '<div class="tray tray-' + side.toLowerCase() + '"><span class="suspension" aria-hidden="true"></span>' +
    '<span class="plate" aria-hidden="true"></span><div class="stack">' + papers + top + '</div></div>';
}
function arena() {
  return heading(publicName(), '공방 진행 중', '30초 동안 상대를 설득해 보세요.', true) +
    '<div class="arena-grid">' +
    sidePanel('A') + '<section class="stage" aria-label="판사와 양쪽 저울"><div class="stage-wing left" aria-hidden="true"></div><div class="stage-wing right" aria-hidden="true"></div>' +
    '<div class="halo" aria-hidden="true"></div><div class="clock"><span>공방 남은 시간</span><strong id="debate-timer" role="timer" aria-live="off">00:18</strong>' +
    '<div class="clock-line" aria-hidden="true"><i></i></div></div>' +
    '<img class="hero" src="../../../../public/assets/' + state.judge + '.png" alt="" width="1024" height="1536" fetchpriority="high"><div class="judge-stamp">' + getJudge() +
    '</div><div class="scale" id="scale" data-tilt="' + (state.debateDeadline ? '' : 'b') + '"><span class="beam" aria-hidden="true"></span><span class="pivot" aria-hidden="true"></span>' +
    tray('A') + tray('B') + '</div><div class="tilt-state">' + (state.debateDeadline ? '현재 저울 · 균형' : '잠정 검토 · B 쪽 근거 우세<small class="voice">' + judges[state.judge][2] + '</small>') + '</div></section>' +
    sidePanel('B') + '</div><div class="arena-foot"><p>마감 전에 접수된 문장이 판결에 들어가요.</p><div class="actions">' +
    button('접수 기록','evidence-all','secondary') + button('개시 연출 보기','preview-opening','secondary') +
    link('검토 화면 보기','review','secondary') + '</div></div>';
}
function review() {
  const waiting = state.review === 'delay';
  const failed = state.review === 'failure';
  const limited = state.review === 'limit';
  const title = limited ? 'AI 검토 한도에 도달했어요' : failed ? '판결을 가져오지 못했어요' : waiting ? '판결을 기다리고 있어요' : 'AI 검토 중';
  return heading(publicName(),'공방 마감','접수된 문장과 준비 자료로 판결을 만들고 있어요.',true) +
    '<div class="review-grid"><div class="review-visual"><div class="ring ring-entry"><div><strong id="review-timer" role="timer" aria-live="off">' +
    (waiting || failed || limited ? '00:00' : '00:15') + '</strong><p>' + (failed || limited ? '검토 중단' : waiting ? '결과 대기' : '검토 남은 시간') + '</p></div></div></div>' +
    '<section class="panel review-copy"><h2>' + title + '</h2><p>' +
    (limited ? '새 검토를 시작할 수 없어요. 이번 공방에서 접수한 문장은 계속 확인할 수 있어요.' : failed ? '접수 기록을 보관했어요. 잠시 뒤 같은 자료로 다시 검토할 수 있어요.' : waiting ? '접수 기록은 그대로예요. 판결이 준비되면 알려드릴게요.' : '양쪽이 보낸 문장과 근거를 함께 살펴보고 있어요.') +
    '</p><div class="receipt recap tag-a"><strong><span class="receipt-mark" aria-hidden="true">A</span>A 쪽 접수</strong><span>' +
    state.cards.A.length + '건</span></div><div class="receipt recap tag-b"><strong><span class="receipt-mark" aria-hidden="true">B</span>B 쪽 접수</strong><span>' +
    state.cards.B.length + '건</span></div><div class="actions">' +
    (failed ? button('다시 검토하기','restart-review') : button('접수 기록 보기','evidence-all','secondary')) +
    '</div><div class="block"><p class="inline-count">예외 상태 시안</p><div class="actions">' + button('지연','delay','secondary') + button('실패','failure','secondary') + button('한도 도달','limit','secondary') +
    '</div></div></section></div>';
}
function scoreBoard(aLabel, bLabel) {
  const { A, B } = sampleScore;
  return '<div class="score" aria-label="판결 비율 A ' + A + ' 대 B ' + B + '"><div class="tag-a">' + aLabel +
    '<strong>' + A + '</strong></div><span>대</span><div class="tag-b">' + bLabel +
    '<strong>' + B + '</strong></div><div class="ratio-bar" aria-hidden="true" style="--ratio-a:' + A +
    'fr;--ratio-b:' + B + 'fr"><i></i><i></i></div></div>';
}
function verdict() {
  const held = state.verdict === 'hold';
  return '<div class="boxed">' + heading(publicName(), held ? '판단 보류' : 'AI 판결문', getJudge(),true) +
    '<section class="panel">' + (held ? '<h2>조금 더 확인할 근거가 필요해요</h2><p>먼저 양보한 사람이 누구였는지 알 수 있는 내용이 부족해요.</p>'
     : '<div class="result-stage">' + scoreBoard('A 쪽','B 쪽') + '</div><h2>판결 이유</h2><blockquote>' +
     judges[state.judge][1] + '</blockquote><h3>둘 다 인정한 내용</h3><p>피자가 한 조각 남았어요.</p>') +
    '<div class="actions">' + button('근거 원문 보기','evidence-all','secondary') + (held ? '' : link('공개 미리보기','consent')) + '</div></section>' +
    '<div class="block"><div class="actions">' + button(held ? '판결 시안 보기' : '보류 상태 보기','toggle-hold','secondary') +
    (held ? '' : button('판결 연출 다시 보기','preview-verdict','secondary')) + '</div></div></div>';
}
function consent() {
  const mine = state.consent[state.side];
  return '<div class="boxed">' + heading('이 판결을 공개할까요?','공개 미리보기','지금 보이는 같은 공개본에 A와 B가 모두 동의하면 게시돼요.') +
    '<section class="panel"><h2>' + publicName() + '</h2><p>청록(A)과 주홍(B)가 마지막 피자 조각을 두고 한 판을 했어요.</p><p><strong>공개 발췌</strong> · “아까 한 조각을 양보했어요.”</p>' +
    '<div class="receipt"><strong>A 동의</strong><span>' + (state.consent.A ? '완료' : '대기') +
    '</span></div><div class="receipt"><strong>B 동의</strong><span>' + (state.consent.B ? '완료' : '대기') +
    '</span></div><p role="status">' + (state.removed ? '기존 공개본을 내렸어요. 다시 게시하려면 양쪽이 새로 동의해야 해요.' : state.published ? '공개했어요.' : '아직 게시되지 않았어요.') + '</p><div class="actions">' +
    (mine ? button('내 동의 철회','confirm-withdraw','danger') : button('이 공개본에 동의','approve')) +
    (state.published ? link('공개본 보기','public','secondary') : '') +
    '</div></section><div class="block"><p class="inline-count">현재 참가자 시안 · ' + state.side + '</p><div class="actions">' +
    button('다른 참가자로 보기','switch','secondary') + button('공개본 수정 상황 보기','edit-public','secondary') + '</div></div></div>';
}
function gallery() {
  return '<div class="boxed">' + heading('공개 판결','판결 구경하기','친구들의 가벼운 공방과 AI 판결을 읽어 보세요.') +
    '<section class="panel">' + (unavailable() ? '<h2>지금 볼 수 있는 공개 판결이 없어요</h2><p class="quiet">새 판결이 게시되면 여기에 표시돼요.</p>' :
     '<ul class="listing"><li><a href="#public">' + publicName() + '</a><p>마지막 한 조각을 누가 먹을지 친구끼리 이야기했어요.</p><span class="inline-count">A ' + sampleScore.A + ' 대 B ' + sampleScore.B + '</span></li></ul>') + '</section></div>';
}
function publicVerdict() {
  return '<div class="boxed">' + (unavailable() ? heading('공개가 종료된 판결이에요','공개 판결','공개 목록에서 읽을 수 있는 판결을 찾아보세요.') + link('공개 목록 보기','gallery')
    : heading(publicName(),'공개 판결','참가자들이 함께 공개를 선택한 판결이에요.',true) + '<section class="panel">' + scoreBoard('청록(A)','주홍(B)') +
    '<h2>판결 요약</h2><p>앞서 한 조각을 양보했다는 설명을 조금 더 구체적으로 보았어요.</p><div class="actions">' +
    button('공개 발췌 보기','public-evidence','secondary') + button('이 판결 신고','report','secondary') + '</div></section>') + '</div>';
}
function moderate() {
  return '<div class="boxed">' + heading('신고 관리','운영자 화면 시안','신고를 확인하고 공개 상태를 변경할 수 있어요.') +
    '<section class="panel">' + (state.reportReason ? '<h2>' + publicName() + '</h2><p>신고 사유 · ' + escapeText(state.reportReason) + '</p><p>처리 상태 · ' +
    (state.removed ? '게시 중단' : '처리 대기') + '</p>' + (state.removed ? '' : button('게시 중단','confirm-moderate','danger')) :
    '<h2>접수된 신고가 없어요</h2><p>공개 상세 시안에서 신고를 접수하면 여기에 표시돼요.</p>' + link('공개 상세 보기','public','secondary')) + '</section></div>';
}
const renderers = { setup, arena, review, verdict, consent, gallery, public: publicVerdict, moderate };
function updateClock(id, deadline, after) {
  function tick() {
    const seconds = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const element = document.getElementById(id);
    if (!element) return;
    element.textContent = clock(seconds);
    if (id === 'review-timer') {
      const progressed = Math.max(0, Math.min(360, (15 - seconds) * 24));
      element.closest('.ring').style.setProperty('--review-angle', progressed + 'deg');
    }
    if (id === 'debate-timer') {
      const track = document.querySelector('.clock-line');
      track.style.setProperty('--left-pct', (seconds / 30 * 100) + '%');
      if (seconds === 5 && notice.textContent !== '공방이 5초 남았어요.') notice.textContent = '공방이 5초 남았어요.';
    }
    if (!seconds) {
      clearInterval(interval);
      after();
    }
  }
  interval = setInterval(tick, 200);
  tick();
}
const impactLabels = { opening: '공방 개시!', accepted: '한 방 접수!', verdict: '판결 나왔다!' };
function playImpact(kind, side='') {
  const stage = screen.querySelector(kind === 'verdict' ? '.result-stage' : '.stage');
  if (!stage) return;
  stage.querySelector('.impact-cue')?.remove();
  const cue = document.createElement('div');
  cue.className = 'impact-cue';
  cue.dataset.kind = kind;
  cue.dataset.side = side;
  cue.setAttribute('aria-hidden','true');
  const rays = document.createElement('span');
  rays.className = 'impact-rays';
  const word = document.createElement('span');
  word.className = 'impact-word';
  word.textContent = impactLabels[kind];
  cue.append(rays, word);
  stage.append(cue);
  setTimeout(() => cue.remove(), 820);
}
function render(id = 'arena', focus=false) {
  clearInterval(interval);
  currentView = id;
  screen.dataset.view = id;
  screen.innerHTML = renderers[id]();
  for (const item of document.querySelectorAll('[data-view]')) {
    if (item.dataset.view === id) item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  if (focus) {
    const heading = screen.querySelector('h1');
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }
  if (id === 'arena' && state.openingPending) {
    state.openingPending = false;
    notice.textContent = '30초 공방이 시작됐어요.';
    playImpact('opening');
  }
  if (id === 'verdict' && state.verdict === 'normal' && !state.verdictShown) {
    state.verdictShown = true;
    notice.textContent = '판결이 나왔어요.';
    playImpact('verdict');
  }
  if (id === 'arena' && state.debateDeadline) updateClock('debate-timer', state.debateDeadline, () => {
    state.debateDeadline = 0;
    state.review = 'normal';
    notice.textContent = '공방이 마감됐어요.';
    requestScreen('review');
  });
  if (id === 'review' && state.review === 'normal') updateClock('review-timer', Date.now() + 15000, () => requestScreen('verdict'));
}
function route(focus) {
  const id = location.hash.slice(1);
  render(views.includes(id) ? id : 'arena', focus);
}
function stopPublication() {
  state.hasPublicationFlow = true;
  state.published = false;
  state.removed = true;
  state.consent = { A: false, B: false };
}
function evidence(side) {
  const sides = side === 'all' ? ['A','B'] : [side];
  const records = sides
    .flatMap(key => state.cards[key].map(record => ({ ...record, side: key })))
    .sort((a, b) => a.seq - b.seq);
  const trail = records.map(record => '<li><strong>' + record.side + ' 쪽 · 접수 ' + receiptNumber(record.seq) +
    '</strong><p>' + escapeText(record.text) + '</p></li>').join('');
  openDialog('접수 기록', trail ? '<ol class="evidence-trail">' + trail + '</ol>' : '<p>아직 접수된 문장이 없어요.</p>');
}
function openMessage(side, seq) {
  const record = state.cards[side]?.find(item => item.seq === seq);
  if (record) openDialog(side + ' 쪽 · 접수 ' + receiptNumber(seq), '<p class="evidence-original">' + escapeText(record.text) + '</p>');
}
const actions = {
  start() {
    const topic = document.querySelector('#topic');
    if (!topic.value.trim()) { topic.setCustomValidity('공방 주제를 입력해 주세요.'); topic.reportValidity(); return; }
    state.title = topic.value.trim();
    state.cards = { A: [], B: [] };
    state.nextReceipt = 1;
    state.openingPending = true;
    state.impactShown = false;
    state.verdictShown = false;
    state.verdict = 'normal';
    state.debateDeadline = Date.now() + 30000;
    requestScreen('arena');
  },
  'preview-opening'() { playImpact('opening'); },
  'preview-verdict'() { playImpact('verdict'); },
  shared() { openDialog('공동 인정 확인', '<p>양쪽이 지금 저장된 같은 문구를 각자 확인하면 공방의 공동 인정으로 표시돼요.</p>'); },
  delay() { state.review = 'delay'; render('review', true); },
  failure() { state.review = 'failure'; render('review', true); },
  limit() { state.review = 'limit'; render('review', true); },
  'restart-review'() { state.review = 'normal'; render('review', true); },
  'toggle-hold'() { state.verdict = state.verdict === 'hold' ? 'normal' : 'hold'; render('verdict', true); },
  switch() { state.side = state.side === 'A' ? 'B' : 'A'; render('consent', true); },
  approve() {
    state.hasPublicationFlow = true;
    state.consent[state.side] = true;
    if (state.consent.A && state.consent.B) { state.published = true; state.removed = false; }
    render('consent', true);
  },
  'confirm-withdraw'() { openDialog('내 공개 동의를 철회할까요?', '<p>게시 중이면 공개 목록과 기존 공개 주소가 닫혀요.</p>', button('동의 철회','withdraw','danger')); },
  withdraw() { dialog.close(); stopPublication(); render('consent', true); },
  'edit-public'() { stopPublication(); render('consent', true); },
  'public-evidence'() { openDialog('공개 발췌','<p>주홍(B) · “아까 한 조각을 양보했어요.”</p>'); },
  report() { openDialog('이 판결 신고', '<label class="field" for="report-reason">신고 사유</label><textarea class="fill" id="report-reason" name="report-reason" autocomplete="off" required maxlength="160"></textarea>', button('신고 보내기','submit-report')); },
  'submit-report'() {
    const reason = document.querySelector('#report-reason');
    if (!reason.value.trim()) { reason.setCustomValidity('신고 사유를 입력해 주세요.'); reason.reportValidity(); return; }
    state.reportReason = reason.value.trim();
    openDialog('신고를 접수했어요','<p>운영자가 대상 공개본을 검토해요.</p>');
  },
  'confirm-moderate'() { openDialog('게시를 중단할까요?', '<p>확정하면 방문자가 이 공개본을 새로 열 수 없어요.</p>', button('게시 중단 확정','stop-public','danger')); },
  'stop-public'() { dialog.close(); stopPublication(); render('moderate', true); }
};
document.addEventListener('click', event => {
  const hit = event.target.closest('[data-action]');
  if (!hit) return;
  const action = hit.dataset.action;
  if (action === 'message') openMessage(hit.dataset.side, Number(hit.dataset.seq));
  else if (action.startsWith('evidence-')) evidence(action.slice(9));
  else actions[action]?.();
});
document.addEventListener('input', event => {
  if (event.target.id === 'topic' || event.target.id === 'report-reason') event.target.setCustomValidity('');
});
document.addEventListener('change', event => {
  if (event.target.name === 'judge') state.judge = event.target.value;
});
document.addEventListener('submit', event => {
  if (!event.target.matches('.composer')) return;
  event.preventDefault();
  const field = document.querySelector('#message');
  const text = field.value.trim();
  if (!text) return;
  const side = state.side;
  const record = { seq: state.nextReceipt++, text };
  state.cards[side].push(record);
  const previous = document.querySelector('.tray-' + side.toLowerCase());
  const replacement = document.createRange().createContextualFragment(tray(side));
  previous.replaceWith(replacement);
  document.querySelector('.tray-' + side.toLowerCase() + ' button')?.classList.add('fresh');
  const list = document.querySelector('#messages-' + side);
  list.querySelector('.empty-log')?.remove();
  list.insertAdjacentHTML('beforeend', messageTicket(side, record, true));
  document.querySelector('[data-count="' + side + '"]').textContent = state.cards[side].length + '건';
  list.scrollTop = list.scrollHeight;
  event.target.reset();
  field.focus({ preventScroll: true });
  if (!state.impactShown) {
    state.impactShown = true;
    playImpact('accepted', side);
  }
  notice.textContent = side + ' 쪽 문장을 접수했어요. ' + state.cards[side].length + '건.';
});
window.addEventListener('hashchange', () => route(true));
route(false);
