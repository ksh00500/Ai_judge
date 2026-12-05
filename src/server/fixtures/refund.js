// The approved local fixture. Values are stable across repeated equivalent claims
// and are illustrative, with no network calls or real-world fact finding.
export function evaluateFixture(snapshot) {
  const firstClaim = side => snapshot.evidence.find(item => item.kind === 'message' && item.submitted_by === side)
  const a = firstClaim('A')
  const b = firstClaim('B')
  const score = (values, source) => values.map(value => ({
    value: source ? value : 0,
    reason: source ? '가상 환불 사례의 고정 검수 점수입니다.' : '접수된 주장이 없어요.',
    ref_ids: source ? [source.ref_id] : []
  }))
  const sides = [a, b].filter(Boolean)
  const supported = Boolean(a && b)
  return {
    scores: { a: score([3, 2, 3], a), b: score([2, 2, 1], b) },
    evidence_gaps: supported ? [] : ['양쪽의 공방 원문 또는 환불 거래 자료'],
    issues: sides.length ? [{
      title: '예약금 환불에 관한 양측의 주장',
      reason: '접수한 각 당사자의 원문을 가상 환불 사례의 비교 자료로 사용했어요.',
      ref_ids: sides.map(item => item.ref_id)
    }] : [],
    summary: supported
      ? '가상 검수 기준에서 A측의 주장 지지도가 더 높게 나왔어요.'
      : '환불 거래를 확인할 자료가 필요해요.'
  }
}
