import test from 'node:test'
import assert from 'node:assert/strict'
import { commonJudgment, presentVerdict, provisionalJudgment } from '../../src/server/judgment/judgment.js'

const snapshot = { evidence: [
  { kind: 'message', ref_id: 'm-1', submitted_by: 'A', text: '출구를 바꾸기로 했어.' },
  { kind: 'message', ref_id: 'm-2', submitted_by: 'B', text: '변경에 동의한 적은 없어.' }
] }
function analysis(a, b) {
  const scores = (values, id) => values.map(value => ({ value, reason: '합의 여부를 설명했어요.', ref_ids: [id] }))
  return {
    scores: { a: scores(a, 'm-1'), b: scores(b, 'm-2') },
    issues: [], evidence_gaps: [], summary: '약속을 바꿨는지 비교했어요.'
  }
}
const decide = raw => commonJudgment('final', raw, snapshot, { requireRatio: true })

test('The dispute cap preserves close margins, weaker-evidence limits and the original citation for all judges', () => {
  for (const [a, b, original, capped] of [
    [[3, 2, 2], [1, 2, 1], 74, 60],
    [[3, 3, 1], [2, 1, 1], 72, 60],
    [[2, 2, 3], [2, 2, 1], 58, 58],
    [[1, 4, 1], [0, 0, 0], 55, 55],
    [[3, 0, 0], [2, 1, 1], 50, 50],
    [[4, 4, 4], [0, 0, 0], 90, 60]
  ]) {
    const raw = analysis(a, b)
    const normal = decide(raw)
    assert.deepEqual(normal.ratio, { a: original, b: 100 - original })
    assert.deepEqual(decide({ ...raw, disputed_only: false }), normal)
    const limited = decide({ ...raw, disputed_only: true })
    assert.deepEqual(limited.ratio, { a: capped, b: 100 - capped })
    assert.equal(limited.additional_information.some(text => text.includes('60대40')), original > 60)
    assert.deepEqual(limited.decisive, normal.decisive)
    if (original === 74) assert.equal(limited.decisive.ref_id, 'm-1')
    for (const style of ['standard', 'gamer', 'detective']) {
      const { presentation, ...shared } = presentVerdict(limited, style)
      assert.equal(presentation.judge_style, style)
      assert.deepEqual(shared, limited)
      assert.doesNotMatch(JSON.stringify(shared), /disputed_only|출구를 바꾸기로|변경에 동의한/)
    }
  }
})

test('Disputed scores preserve direction, symmetry and monotonicity across all 15,625 pairs', () => {
  const rows = Array.from({ length: 125 }, (_, i) => [Math.floor(i / 25), Math.floor(i / 5) % 5, i % 5])
  const points = ([s, l, r]) => 10 * s + 6 * l + 4 * r
  const shares = rows.map(a => rows.map(b => {
    const { ratio } = decide({ ...analysis(a, b), disputed_only: true })
    const margin = points(a) - points(b)
    const leader = margin > 0 ? a : b
    const limit = Math.max(leader[0], leader[2]) < 2 ? 5 : 10
    assert.equal(ratio.a, 50 + Math.max(-limit, Math.min(limit, margin)))
    assert.equal(ratio.a + ratio.b, 100)
    return ratio.a
  }))
  for (const [i, a] of rows.entries()) for (const [j, b] of rows.entries()) {
    assert.equal(shares[i][j] + shares[j][i], 100)
    for (const [k, step] of [25, 5, 1].entries()) {
      if (a[k] < 4) assert.ok(shares[i + step][j] >= shares[i][j])
      if (b[k] < 4) assert.ok(shares[i][j + step] <= shares[i][j])
    }
  }
})

test('Only public final analysis accepts the optional strict boolean and rejects other extra fields', () => {
  const raw = analysis([3, 2, 2], [1, 2, 1])
  for (const disputed_only of ['false', 'true', null, 0, 1, [], {}]) {
    assert.throws(() => decide({ ...raw, disputed_only }), /INVALID_ANALYSIS/)
  }
  assert.throws(() => decide({ ...raw, unknown: true }), /INVALID_ANALYSIS/)
  for (const disputed_only of [false, true]) {
    const flagged = { ...raw, disputed_only }
    assert.throws(() => decide({ ...flagged, unknown: true }), /INVALID_ANALYSIS/)
    assert.throws(() => commonJudgment('old', flagged, snapshot, { requireRatio: false }), /INVALID_ANALYSIS/)
    assert.throws(() => provisionalJudgment(flagged, snapshot, 'standard'), /INVALID_ANALYSIS/)
  }
})
