import { STYLES } from '../../shared/contracts/protocol.js'

const weights = [50, 30, 20]
const styleText = {
  standard: ['제출된 자료를 바탕으로 판단한 내용을 알려드려요.', '지금 확인하는 쟁점'],
  gamer: ['접수된 기록을 확인했어요. 결과부터 볼게요.', '지금 체크할 포인트'],
  detective: ['남은 단서를 대조했어요. 확인한 사실부터 짚어볼게요.', '이번에 확인할 단서']
}

export function evidenceSnapshot(store, room, through) {
  const list = store.messages(room.id, 0, through, 200).map(message => ({
    ref_id: 'm-' + message.seq, kind: 'message', text: message.text,
    submitted_by: message.author_side, seq: message.seq, accepted_at: message.accepted_at
  }))
  const prep = room.preparation
  if (prep.third_party) list.push({
    ref_id: 'p-' + prep.revision, kind: 'third_party', preparation_revision: prep.revision,
    ...prep.third_party
  })
  if (prep.common_text && prep.confirmed.A && prep.confirmed.B) list.push({
    ref_id: 'c-' + prep.common_revision, kind: 'common_statement', text: prep.common_text,
    submitted_by: 'A·B', preparation_revision: prep.revision
  })
  return { title: room.title, preparation_revision: prep.revision, evaluated_through_seq: through, evidence: list }
}

function structure(value, names) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name))
}
const prose = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 3000

export function validateAnalysis(raw, snapshot, { allowDisputed = false } = {}) {
  const refs = new Set(snapshot.evidence.map(item => item.ref_id))
  const validRefs = items => Array.isArray(items) && items.every(item => refs.has(item))
  const validScale = values => Array.isArray(values) && values.length === 3 && values.every(score =>
    structure(score, ['value', 'reason', 'ref_ids']) && Number.isInteger(score.value) &&
    score.value >= 0 && score.value <= 4 && prose(score.reason) && validRefs(score.ref_ids) &&
    (score.value === 0 || score.ref_ids.length > 0))
  const fields = ['scores', 'issues', 'evidence_gaps', 'summary']
  if (allowDisputed && typeof raw?.disputed_only === 'boolean') fields.push('disputed_only')
  if (!structure(raw, fields) ||
      !structure(raw.scores, ['a', 'b']) || !validScale(raw.scores.a) || !validScale(raw.scores.b) ||
      !prose(raw.summary) || !Array.isArray(raw.evidence_gaps) || !raw.evidence_gaps.every(prose) ||
      !Array.isArray(raw.issues) || !raw.issues.every(issue => structure(issue, ['title', 'reason', 'ref_ids']) &&
        prose(issue.title) && prose(issue.reason) && validRefs(issue.ref_ids))) {
    throw new Error('INVALID_ANALYSIS')
  }
  return raw
}

const weight = scores => scores.reduce((sum, score, index) => sum + score.value * weights[index], 0)

export function ratioFromWeights(a, b) {
  const total = a + b
  if (!total) return null
  const whole = Math.floor(100 * a / total)
  const twiceRemainder = 2 * (100 * a % total)
  const rounded = whole + Number(twiceRemainder > total || (twiceRemainder === total && whole % 2 === 1))
  return { a: rounded, b: 100 - rounded }
}

// Each rubric level shifts the lead by 10, 6 or 4 points. A clear topic alone
// cannot turn an unsupported preference into a landslide.
function battleRatio(difference, leader) {
  const cap = leader[0].value < 2 && leader[2].value < 2 ? 5 : 40
  const a = 50 + Math.sign(difference) * Math.min(cap, Math.abs(difference) / 5)
  return { a, b: 100 - a }
}

function decisiveMessage(scores, evidence, difference) {
  if (!difference) return
  const side = difference > 0 ? 'A' : 'B'
  const winner = difference > 0 ? scores.a : scores.b
  const other = difference > 0 ? scores.b : scores.a
  const own = new Set(evidence.filter(item => item.kind === 'message' && item.submitted_by === side)
    .map(item => item.ref_id))
  let best = 0
  let pick
  // The first supporting message is the model's strongest citation for that
  // criterion. Keep only a reference so sharing never copies the original text.
  for (const [index, criterion] of [[0, 'support'], [2, 'rebuttal']]) {
    const score = winner[index]
    const lead = (score.value - other[index].value) * weights[index]
    if (score.value < 2 || lead <= best) continue
    const ref_id = score.ref_ids.find(ref => own.has(ref))
    if (!ref_id) continue
    best = lead
    pick = { side, criterion, ref_id, reason: score.reason }
  }
  return pick
}

export function commonJudgment(id, raw, snapshot, { requireRatio = false } = {}) {
  const value = validateAnalysis(raw, snapshot, { allowDisputed: requireRatio })
  const a = weight(value.scores.a)
  const b = weight(value.scores.b)
  let ratio = requireRatio
    ? battleRatio(a - b, a > b ? value.scores.a : value.scores.b)
    : value.evidence_gaps.length ? null : ratioFromWeights(a, b)
  // Apply the ceiling after the normal score so ties, narrow wins and the
  // stricter weak-evidence ceiling stay intact. Never infer it from missing details alone.
  const limited = requireRatio && value.disputed_only && Math.max(ratio.a, ratio.b) > 60
  if (limited) ratio = a > b ? { a: 60, b: 40 } : { a: 40, b: 60 }
  const gaps = limited
    ? ['핵심 사실을 확인하기 어려워 두 설명의 설득력만 비교하고 격차는 최대 60대40으로 제한했어요.', ...value.evidence_gaps]
    : value.evidence_gaps
  const decisive = requireRatio && decisiveMessage(value.scores, snapshot.evidence, a - b)
  return {
    judgment_id: id, outcome: ratio ? 'decided' : 'held', ratio,
    ...(decisive && { decisive }),
    conclusion: requireRatio && !a && !b ? '제출된 자료로는 어느 쪽에도 우위를 줄 근거가 없어 동률로 판단했어요.' : value.summary,
    common_statement_ref_id: snapshot.evidence.find(item => item.kind === 'common_statement')?.ref_id ?? null,
    issues: value.issues.map((issue, index) => ({ issue_id: index + 1, ...issue })),
    additional_information: gaps.length || ratio ? gaps : ['양쪽 주장을 뒷받침하는 자료를 추가해 주세요.']
  }
}

export function publicFallbackVerdict(job, reason) {
  const conclusion = reason === 'budget_limited'
    ? 'AI 검토 한도에 도달해 비교 점수를 계산하지 못했어요. 이번 공방은 기본 비율 50 대 50으로 마무리해요.'
    : 'AI 점수를 확인할 수 없어 이번 공방은 기본 비율 50 대 50으로 마무리해요.'
  return presentVerdict({
    judgment_id: job.close_id, outcome: 'decided', ratio: { a: 50, b: 50 }, conclusion,
    fallback: true, common_statement_ref_id: null, issues: [], additional_information: []
  }, job.style)
}

export function presentVerdict(value, style) {
  const safeStyle = STYLES.includes(style) ? style : 'standard'
  return { ...value, presentation: { judge_style: safeStyle,
    verdict_text: styleText[safeStyle][0] + '\n' + value.conclusion } }
}

function standoutMessages(scores, evidence, previous) {
  const highlighted = new Set(previous)
  const candidates = { A: [], B: [] }
  const sides = new Map(evidence.filter(item => item.kind === 'message')
    .map(item => [item.ref_id, item.submitted_by]))
  for (const message of evidence) {
    if (message.kind !== 'message' || !Number.isSafeInteger(message.seq) ||
        highlighted.has(message.seq) || !Object.hasOwn(candidates, message.submitted_by)) continue
    const rubric = scores[message.submitted_by.toLowerCase()]
    const attributed = rubric.map(score => {
      const sideRefs = score.ref_ids.filter(ref => sides.get(ref) === message.submitted_by)
      return sideRefs.length === 1 && sideRefs[0] === message.ref_id ? score.value : 0
    })
    if (!attributed.includes(4) && attributed.filter(value => value >= 3).length < 2) continue
    candidates[message.submitted_by].push({
      seq: message.seq, support: attributed.reduce((sum, value, index) => sum + value * weights[index], 0)
    })
  }
  for (const side of ['A', 'B']) {
    const best = candidates[side].sort((a, b) => b.support - a.support || b.seq - a.seq)[0]
    if (best) highlighted.add(best.seq)
  }
  return [...highlighted]
}

export function provisionalJudgment(raw, snapshot, style, { previousHighlights } = {}) {
  const value = validateAnalysis(raw, snapshot)
  const a = weight(value.scores.a)
  const b = weight(value.scores.b)
  const strength = value.evidence_gaps.length || !a && !b ? 0 : Math.abs(a - b) / (a + b)
  const label = styleText[style]?.[1] ?? styleText.standard[1]
  return {
    lean: strength < .1 ? 'neutral' : (a > b ? 'a' : 'b'),
    strength: strength < .1 ? 0 : strength,
    evaluated_through_seq: snapshot.evaluated_through_seq,
    ...(previousHighlights && {
      highlighted_seqs: standoutMessages(value.scores, snapshot.evidence, previousHighlights)
    }),
    comment: value.issues[0] ? label + ' · ' + value.issues[0].title : '현재 검토 중이에요.'
  }
}
