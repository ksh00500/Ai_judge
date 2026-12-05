import test from 'node:test'
import assert from 'node:assert/strict'
import { commonJudgment, presentVerdict, ratioFromWeights } from '../../src/server/judgment/judgment.js'
import { evaluateFixture } from '../../src/server/fixtures/refund.js'

const snapshot = { evidence: [
  { ref_id: 'm-1', kind: 'message', submitted_by: 'A' },
  { ref_id: 'm-2', kind: 'message', submitted_by: 'B' }
] }

test('TC-010 and TC-011: common judgment, separate voice and held outcome', () => {
  const common = commonJudgment('fixture', evaluateFixture(snapshot), snapshot)
  assert.deepEqual(common.ratio, { a: 60, b: 40 })
  const voices = ['standard', 'gamer', 'detective'].map(style => presentVerdict(common, style))
  for (const { presentation, ...shared } of voices) {
    assert.deepEqual(shared, common)
    assert(presentation.verdict_text.includes(common.conclusion))
  }
  assert.equal(new Set(voices.map(voice => voice.presentation.verdict_text)).size, 3)
  const empty = { evidence: [] }
  const held = commonJudgment('held', evaluateFixture(empty), empty)
  assert.equal(held.outcome, 'held')
  assert.equal(held.ratio, null)
  const publicDraw = commonJudgment('draw', evaluateFixture(empty), empty, { requireRatio: true })
  assert.equal(publicDraw.outcome, 'decided')
  assert.deepEqual(publicDraw.ratio, { a: 50, b: 50 })
  for (let a = 0; a <= 400; a += 10) for (let b = 0; b <= 400; b += 10) {
    const ratio = ratioFromWeights(a, b)
    if (!ratio) continue
    assert.equal(ratio.a + ratio.b, 100)
    assert.equal(ratio.a, ratioFromWeights(b, a).b)
  }
})

test('TC-020: an unknown source prevents judgment', () => {
  const analysis = evaluateFixture(snapshot)
  analysis.issues[0].ref_ids.push('m-42')
  assert.throws(() => commonJudgment('fixture', analysis, snapshot), /INVALID_ANALYSIS/)
})
