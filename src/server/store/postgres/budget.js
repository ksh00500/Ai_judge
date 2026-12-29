import { randomUUID } from 'node:crypto'
import { isUuid, one } from '../../public-api/common.js'
import { addMeterEntry, expireSettledMeter, meterSubjects, participantQuotaAllows } from './participant-meter.js'
import limits from '../../../shared/contracts/budget.js'

const LIMITS = Object.fromEntries(Object.entries(limits).map(([field, value]) => [field, BigInt(value)]))
const auditId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(value)

export function createPostgresBudget(db, project, { participantLimits } = {}) {
  async function locked(client) {
    await client.query('INSERT INTO ai_project_budget(project) VALUES ($1) ON CONFLICT DO NOTHING', [project])
    return one(client, 'SELECT halted FROM ai_project_budget WHERE project=$1 FOR UPDATE', [project])
  }
  async function admitted(client, caseId, estimate, now) {
    if ((await locked(client)).halted) return false
    const totals = await one(client, "WITH entries AS (SELECT case_id,actual IS NULL AS pending," +
      "coalesce(charge_date::timestamp AT TIME ZONE 'UTC',reserved_at) AS charged_at," +
      "coalesce(actual,reserved) AS amount FROM ai_call_ledger LEFT JOIN ai_cost_reconciliation ON call_id=id " +
      "WHERE project=$1 AND status<>'released') " +
      "SELECT coalesce(sum(amount) FILTER(WHERE case_id=$2),0) AS case_total," +
      "coalesce(sum(amount) FILTER(WHERE pending OR charged_at>=date_trunc('day',$3::timestamptz,'UTC')),0) AS day_total," +
      "coalesce(sum(amount) FILTER(WHERE pending OR charged_at>=date_trunc('month',$3::timestamptz,'UTC')),0) AS month_total " +
      "FROM entries", [project, caseId, new Date(now)])
    // Other rooms retain only the part not already included in the ledger above.
    const { remaining } = await one(client, `SELECT coalesce(sum(greatest(h.amount - coalesce((
      SELECT sum(coalesce(l.actual,l.reserved)) FROM ai_call_ledger l
      WHERE l.case_id=h.case_id AND l.project=h.project AND l.status<>'released'
    ),0),0)),0) AS remaining FROM room_budget_hold h WHERE h.project=$1 AND h.case_id<>$2`, [project, caseId])
    return Object.entries(LIMITS).every(([field, limit]) =>
      BigInt(totals[field]) + BigInt(estimate) + (field === 'case_total' ? 0n : BigInt(remaining)) <= limit)
  }
  return {
    async holdRoom(client, caseId, amount, now) {
      if (!await admitted(client, caseId, amount, now)) return false
      await client.query('INSERT INTO room_budget_hold(case_id,project,amount) VALUES ($1,$2,$3)', [caseId, project, amount])
      return true
    },
    async canCover(caseId, estimate) {
      return db.transaction(async client => admitted(client, caseId, estimate, await db.now(client)))
    },
    async reserveInputCount(caseId, minimumCost, input, minimumOutput = 0) {
      return db.transaction(async client => {
        const now = await db.now(client)
        if (!await admitted(client, caseId, minimumCost, now)) return null
        const subjects = await meterSubjects(client, caseId)
        if (!await participantQuotaAllows(client, project, subjects, now, participantLimits,
          { calls: 2, input, output: minimumOutput, cost: minimumCost })) return null
        const id = randomUUID()
        await addMeterEntry(client, { id, project, subjects, ledgerId: null, now, input, output: 0 })
        await expireSettledMeter(client, project, now)
        return id
      })
    },
    async recordInputCount(id, input) {
      await db.query('UPDATE ai_participant_meter SET input_tokens=$3 WHERE project=$1 AND call_id=$2 AND ledger_id IS NULL',
        [project, id, input])
    },
    async reserve(caseId, estimate, model, mode, profile, { input = 96_000, output = mode === 'provisional' ? 512 : 2000 } = {}) {
      return db.transaction(async client => {
        const now = await db.now(client)
        if (!await admitted(client, caseId, estimate, now)) return null
        const subjects = await meterSubjects(client, caseId)
        if (!await participantQuotaAllows(client, project, subjects, now, participantLimits,
          { calls: 1, input, output, cost: estimate })) return null
        const id = randomUUID()
        await client.query('INSERT INTO ai_call_ledger (id,project,case_id,mode,model,profile,reserved,reserved_at) ' +
          'VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, project, caseId, mode, model, profile, estimate, new Date(now)])
        await addMeterEntry(client, { id, project, subjects, ledgerId: id, now, input, output })
        return id
      })
    },
    async sent(id) {
      const result = await db.query("UPDATE ai_call_ledger SET status='sent',client_request_id=id " +
        "WHERE id=$1 AND project=$2 AND status='reserved'", [id, project])
      return result.rowCount === 1
    },
    async release(id) {
      await db.query("UPDATE ai_call_ledger SET status='released' WHERE id=$1 AND project=$2 AND status='reserved'", [id, project])
    },
    async uncertain(id, requestId = null) {
      await db.query("UPDATE ai_call_ledger SET status='uncertain',request_id=$3 WHERE id=$1 AND project=$2 AND status='sent'",
        [id, project, requestId])
    },
    async settle(id, actual, input, output, requestId = null, outOfBounds = false) {
      return db.transaction(async client => {
        await locked(client)
        const row = await one(client, 'SELECT reserved,actual,status,EXISTS (SELECT 1 FROM ai_cost_reconciliation ' +
          'WHERE call_id=ai_call_ledger.id) AS reconciled FROM ai_call_ledger WHERE id=$1 AND project=$2 FOR UPDATE',
        [id, project])
        if (!row || !['sent', 'uncertain', 'settled'].includes(row.status)) return false
        const within = !outOfBounds && BigInt(actual) <= BigInt(row.reserved)
        // A delayed generation response must not overwrite independently reconciled costs.
        if (row.reconciled) {
          if (!within) await client.query('UPDATE ai_project_budget SET halted=true WHERE project=$1', [project])
          return within
        }
        if (row.actual !== null) return BigInt(row.actual) === BigInt(actual)
        await client.query("UPDATE ai_call_ledger SET actual=$2,status='settled',input_tokens=$3,output_tokens=$4,request_id=$5 WHERE id=$1",
          [id, actual, input, output, requestId])
        if (!within) await client.query('UPDATE ai_project_budget SET halted=true WHERE project=$1', [project])
        return within
      })
    },
    async pending(after = null) {
      if (after !== null && !isUuid(after)) throw new Error('Invalid reconciliation cursor')
      const { rows } = await db.query(
        "SELECT id AS ledger_id,model,mode,status,reserved AS reserved_nanos,reserved_at,request_id,client_request_id " +
        "FROM ai_call_ledger WHERE project=$1 AND status IN ('sent','uncertain') AND ($2::uuid IS NULL OR id>$2) " +
        "ORDER BY id LIMIT 101", [project, after])
      return { items: rows.slice(0, 100), next_cursor: rows.length > 100 ? rows[99].ledger_id : null }
    },
    async reconcile(input, operator) {
      const { ledger_id: id, matched_by: matchedBy, request_ref: requestRef, evidence_ref: evidenceRef,
        charge_date: chargeDate, charged_nanos: charged } = input ?? {}
      const chargeTime = typeof chargeDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(chargeDate)
        ? new Date(chargeDate) : new Date(NaN)
      if (!isUuid(id) || !['client_request_id','request_id'].includes(matchedBy) ||
          ![requestRef, evidenceRef, operator].every(auditId) || !Number.isSafeInteger(charged) || charged < 0 ||
          !Number.isFinite(chargeTime.getTime()) || chargeTime.toISOString().slice(0, 10) !== chargeDate) {
        return 'invalid_evidence'
      }
      return db.transaction(async client => {
        await locked(client)
        const row = await one(client, 'SELECT status,reserved,reserved_at,request_id,client_request_id ' +
          'FROM ai_call_ledger WHERE project=$1 AND id=$2 FOR UPDATE', [project, id])
        if (!row) return 'not_pending'
        const prior = await one(client, "SELECT evidence_ref,matched_by,request_ref,to_char(charge_date,'YYYY-MM-DD') AS charge_date,charged_nanos " +
          'FROM ai_cost_reconciliation WHERE call_id=$1', [id])
        if (prior) {
          return prior.evidence_ref === evidenceRef && prior.matched_by === matchedBy &&
            prior.request_ref === requestRef && prior.charge_date === chargeDate && Number(prior.charged_nanos) === charged
            ? 'already_reconciled' : 'conflicting_evidence'
        }
        if (!['sent','uncertain'].includes(row.status)) return 'not_pending'
        const now = new Date(await db.now(client))
        if (row[matchedBy] !== requestRef || chargeDate < row.reserved_at.toISOString().slice(0, 10) ||
            chargeDate > now.toISOString().slice(0, 10)) return 'unmatched_evidence'
        const recorded = await client.query(
          'INSERT INTO ai_cost_reconciliation (call_id,evidence_ref,matched_by,request_ref,operator_id,charge_date,charged_nanos,reconciled_at) ' +
          'VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(evidence_ref) DO NOTHING',
          [id, evidenceRef, matchedBy, requestRef, operator, chargeDate, charged, now])
        if (recorded.rowCount !== 1) return 'conflicting_evidence'
        await client.query("UPDATE ai_call_ledger SET status='settled',actual=$2 WHERE id=$1", [id, charged])
        if (BigInt(charged) > BigInt(row.reserved)) {
          await client.query('UPDATE ai_project_budget SET halted=true WHERE project=$1', [project])
        }
        return 'reconciled'
      })
    }
  }
}
