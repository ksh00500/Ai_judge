import { createHash } from 'node:crypto'

const scope = 'judgefight-ai-v1:'

export const initialParticipantLimits = Object.freeze({
  calls: 10,
  input: 960_000,
  output: 5_536,
  cost: 600_000_000
})

export async function meterSubjects(client, caseId) {
  const { rows } = await client.query('SELECT session_id FROM participant WHERE case_id=$1 ORDER BY side', [caseId])
  return rows.map(({ session_id }) => createHash('sha256').update(scope + session_id).digest('hex'))
}

export async function participantQuotaAllows(client, project, subjects, now, limits, next) {
  if (!limits) return true
  if (subjects.length !== 2) return false
  const { rows } = await client.query(`
    SELECT m.subject_hash, count(*) AS calls, sum(coalesce(l.input_tokens,m.input_tokens)) AS input,
      sum(coalesce(l.output_tokens,m.output_tokens)) AS output, sum(coalesce(l.actual,l.reserved,0)) AS cost
    FROM ai_participant_meter m LEFT JOIN ai_call_ledger l ON l.id=m.ledger_id
    LEFT JOIN ai_cost_reconciliation r ON r.call_id=l.id
    WHERE m.project=$1 AND m.subject_hash=ANY($2::text[])
      AND (l.status IS NULL OR l.status<>'released')
      AND (coalesce(r.charge_date::timestamp AT TIME ZONE 'UTC',m.attempted_at) >= date_trunc('day',$3::timestamptz,'UTC')
        OR (m.ledger_id IS NOT NULL AND l.actual IS NULL))
    GROUP BY m.subject_hash
  `, [project, subjects, new Date(now)])
  const totals = new Map(rows.map(row => [row.subject_hash, row]))
  return subjects.every(subject => Object.entries(limits).every(([metric, limit]) =>
    BigInt(totals.get(subject)?.[metric] ?? 0) + BigInt(next[metric]) <= BigInt(limit)))
}

export function addMeterEntry(client, { id, project, subjects, ledgerId, now, input, output }) {
  return client.query(`INSERT INTO ai_participant_meter
    (call_id,project,subject_hash,ledger_id,attempted_at,input_tokens,output_tokens)
    SELECT $1,$2,actor,$3,$4,$5,$6 FROM unnest($7::text[]) AS source(actor)
  `, [id, project, ledgerId, new Date(now), input, output, subjects])
}

export function expireSettledMeter(client, project, now) {
  return client.query(`DELETE FROM ai_participant_meter m WHERE m.project=$1 AND m.attempted_at<$2
    AND (m.ledger_id IS NULL OR EXISTS (SELECT 1 FROM ai_call_ledger l WHERE l.id=m.ledger_id
      AND l.status IN ('released','settled')))
  `, [project, new Date(now - 30 * 86_400_000)])
}
