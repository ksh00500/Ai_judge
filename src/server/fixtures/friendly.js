// A deterministic, synthetic result for local preview and integration tests.
export function friendlyFixture(snapshot) {
  const supports = side => snapshot.evidence.find(row => row.kind === 'message' && row.submitted_by === side)
  const a = supports('A')
  const b = supports('B')
  const score = (item, levels) => levels.map(value => ({
    value: item ? value : 0,
    reason: item ? '해당 쪽이 주제에 관한 주장과 이유를 제출했어요.' : '이쪽의 접수 문장이 없어요.',
    ref_ids: item ? [item.ref_id] : []
  }))
  return {
    scores: { a: score(a, [3, 2, 3]), b: score(b, [2, 2, 1]) },
    issues: a && b ? [{ title: snapshot.title, reason: '접수된 두 주장의 근거를 비교했어요.', ref_ids: [a.ref_id, b.ref_id] }] : [],
    evidence_gaps: a && b ? [] : ['두 사람의 주장을 함께 확인할 자료가 필요해요.'],
    summary: a && b ? '두 쪽이 보낸 설명을 접수 기록에서 비교했어요.' : '현재 자료로는 두 주장을 충분히 비교하기 어려워요.'
  }
}
