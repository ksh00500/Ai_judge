import test from 'node:test'
import assert from 'node:assert/strict'
import { commonJudgment, presentVerdict, provisionalJudgment, ratioFromWeights } from '../../src/server/judgment/judgment.js'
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

test('provisional highlights select strong messages identifiable on their own side even with caveats', () => {
  const live = { evaluated_through_seq: 4, evidence: [
    ...snapshot.evidence.map((message, i) => ({ ...message, seq: i + 1 })),
    { ref_id: 'm-3', kind: 'message', submitted_by: 'A', seq: 3 },
    { ref_id: 'm-4', kind: 'message', submitted_by: 'B', seq: 4 },
    { ref_id: 'c-1', kind: 'common_statement', submitted_by: 'A·B' }
  ] }
  const score = (value, ...ref_ids) => ({ value, reason: '등록된 자료를 비교했어요.', ref_ids })
  const raw = {
    scores: {
      a: [score(4, 'm-1', 'm-3'), score(4, 'c-1'), score(4, 'm-3', 'm-2')],
      b: [score(4, 'm-3'), score(3, 'm-4'), score(3, 'm-4')]
    },
    issues: [], evidence_gaps: [], summary: '두 주장을 검토했어요.'
  }
  const old = provisionalJudgment(raw, live, 'standard')
  assert.deepEqual(provisionalJudgment(raw, live, 'gamer', { previousHighlights: [] }),
    { ...old, highlighted_seqs: [3, 4] })
  const next = { ...raw, scores: { ...raw.scores, a: [score(4, 'm-1'), score(4, 'm-3'), score(4, 'm-3')] } }
  assert.deepEqual(provisionalJudgment(next, live, 'detective', { previousHighlights: [3, 4] }).highlighted_seqs,
    [3, 4, 1])
  const withCaveat = provisionalJudgment({ ...next, evidence_gaps: ['자료가 더 필요해요.'] }, live, 'standard',
    { previousHighlights: [3, 4] })
  assert.deepEqual(withCaveat.highlighted_seqs, [3, 4, 1])
  assert.equal(withCaveat.lean, 'neutral')
  assert.equal(withCaveat.strength, 0)
})
