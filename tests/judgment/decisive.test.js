import test from 'node:test'
import assert from 'node:assert/strict'
import { commonJudgment, presentVerdict, publicFallbackVerdict } from '../../src/server/judgment/judgment.js'
import { friendlyFixture } from '../../src/server/fixtures/friendly.js'

const snapshot = {
  title: '약속을 지켰을까?',
  evidence: [
    { kind: 'message', ref_id: 'm-1', submitted_by: 'A', text: '약속 장소에 5분 일찍 왔어.' },
    { kind: 'message', ref_id: 'm-2', submitted_by: 'B', text: '약속한 출구가 다르잖아.' },
    { kind: 'message', ref_id: 'm-3', submitted_by: 'A', text: '출구를 바꾸기로 한 대화가 있어.' },
    { kind: 'common_statement', ref_id: 'c-1', submitted_by: 'A·B', text: '만나기로 한 날이다.' },
    { kind: 'third_party', ref_id: 'p-1', submitted_by: 'A', text: '먼저 온 것을 봤어.' }
  ]
}

const reasons = ['시간을 확인할 자료를 제시했어요.', '약속과의 관련성을 설명했어요.', '상대가 지적한 장소 문제에 답했어요.']
function analysis(a, b) {
  const scores = (values, id) => values.map((value, i) => ({ value, reason: reasons[i], ref_ids: [id] }))
  return {
    scores: { a: scores(a, 'm-1'), b: scores(b, 'm-2') },
    issues: [{ title: '도착 시각', reason: '양쪽 기록을 비교했어요.', ref_ids: ['m-1', 'm-2'] }],
    evidence_gaps: [], summary: '도착 시각과 장소를 함께 검토했어요.'
  }
}
const decide = raw => commonJudgment('test', raw, snapshot, { requireRatio: true })
const noHighlight = verdict => assert.equal(Object.hasOwn(verdict, 'decisive'), false)

test('All 15,625 rubric pairs give bounded complementary shares, symmetric and monotone in each score', () => {
  const rows = Array.from({ length: 125 }, (_, i) => [Math.floor(i / 25), Math.floor(i / 5) % 5, i % 5])
  // Express each score step directly in percentage points for an independent oracle.
  const points = ([support, link, rebuttal]) => 10 * support + 6 * link + 4 * rebuttal
  const matrix = rows.map(a => rows.map(b => {
    const verdict = decide(analysis(a, b))
    const { ratio } = verdict
    const delta = points(a) - points(b)
    const winner = delta > 0 ? a : b
    const cap = Math.max(winner[0], winner[2]) < 2 ? 5 : 40
    assert.equal(verdict.outcome, 'decided')
    assert.equal(ratio.a, 50 + Math.max(-cap, Math.min(cap, delta)))
    assert.equal(ratio.a + ratio.b, 100)
    assert.ok(Number.isInteger(ratio.a) && ratio.a >= 10 && ratio.a <= 90)
    if (!delta || cap === 5) noHighlight(verdict)
    return ratio.a
  }))
  for (const [i, a] of rows.entries()) for (const [j, b] of rows.entries()) {
    const share = matrix[i][j]
    assert.equal(share + matrix[j][i], 100)
    for (const [k, step] of [25, 5, 1].entries()) {
      if (a[k] < 4) assert.ok(matrix[i + step][j] >= share)
      if (b[k] < 4) assert.ok(matrix[i][j + step] <= share)
    }
  }
})

test('The public fixture highlights the same support across judges and preserves legacy outcomes', () => {
  const raw = friendlyFixture(snapshot)
  const legacy = commonJudgment('old', raw, snapshot)
  assert.deepEqual(legacy.ratio, { a: 60, b: 40 })
  noHighlight(legacy)
  raw.evidence_gaps.push('도착 시각의 원본 기록이 더 필요해요.')
  const held = commonJudgment('old', raw, snapshot, { requireRatio: false })
  assert.equal(held.ratio, null)
  assert.equal(held.outcome, 'held')
  noHighlight(held)
  const verdict = decide(raw)
  assert.deepEqual(verdict.ratio, { a: 68, b: 32 })
  assert.deepEqual(verdict.decisive, {
    side: 'A', ref_id: 'm-1', criterion: 'support', reason: raw.scores.a[0].reason
  })
  for (const style of ['standard', 'gamer', 'detective']) {
    const { presentation, ...shared } = presentVerdict(verdict, style)
    assert.equal(presentation.judge_style, style)
    assert.deepEqual(shared, verdict)
    noHighlight(publicFallbackVerdict({ close_id: 'none', style }, 'budget_limited'))
  }
})

test('Decisive evidence follows the winner’s largest eligible weighted advantage and citation order', () => {
  // 60 rebuttal points beat a 50-point support advantage. Link is not eligible.
  const raw = analysis([3, 4, 4], [2, 0, 1])
  raw.scores.a[2].ref_ids = ['p-1', 'm-2', 'm-3', 'm-1']
  const verdict = decide(raw)
  assert.deepEqual(verdict.ratio, { a: 90, b: 10 })
  assert.deepEqual(verdict.decisive, { side: 'A', ref_id: 'm-3', criterion: 'rebuttal', reason: reasons[2] })
  for (const item of snapshot.evidence) assert.ok(!JSON.stringify(verdict).includes(item.text))
  raw.scores.a[2].ref_ids = ['m-2', 'c-1', 'p-1']
  assert.deepEqual(decide(raw).decisive, { side: 'A', ref_id: 'm-1', criterion: 'support', reason: reasons[0] })
  raw.scores.a[0].ref_ids = ['p-1', 'c-1', 'm-2']
  noHighlight(decide(raw)) // The issue and link still cite an A message.
  const right = decide(analysis([4, 0, 0], [2, 4, 2]))
  assert.deepEqual(right.ratio, { a: 38, b: 62 })
  assert.deepEqual(right.decisive, { side: 'B', ref_id: 'm-2', criterion: 'rebuttal', reason: reasons[2] })
})

test('A link-only lead, tied criterion, one-point evidence, draw or invalid reference cannot create a highlight', () => {
  const thin = decide(analysis([1, 4, 1], [0, 0, 0]))
  assert.deepEqual(thin.ratio, { a: 55, b: 45 })
  noHighlight(thin)
  noHighlight(decide(analysis([3, 4, 3], [3, 0, 3])))
  noHighlight(decide(analysis([1, 4, 2], [0, 0, 3])))
  const tied = decide(analysis([3, 0, 0], [2, 1, 1]))
  assert.deepEqual(tied.ratio, { a: 50, b: 50 })
  noHighlight(tied)
  const bad = analysis([4, 2, 2], [0, 0, 0])
  bad.scores.a[0].ref_ids = ['m-999']
  assert.throws(() => decide(bad), /INVALID_ANALYSIS/)
})
