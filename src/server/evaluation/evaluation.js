import { randomUUID } from 'node:crypto'
import { closeDebate } from '../debate/debate.js'
import { commonJudgment, evidenceSnapshot, presentVerdict, provisionalJudgment } from '../judgment/judgment.js'
import { expect, fields, iso, positiveInteger, uuid } from '../../shared/contracts/protocol.js'

export function publicEvaluation(room) {
  const job = room.evaluation
  if (!job) return null
  return { close_id: job.close_id, attempt: job.attempt, status: job.status,
    ...(job.failure_reason && { failure_reason: job.failure_reason }) }
}

export function verdictView(room, now) {
  return {
    phase: room.phase, server_now: iso(now),
    evaluation: publicEvaluation(room),
    verdict: room.verdict ? presentVerdict(room.verdict, room.preparation.judge_style) : null
  }
}

export function requestRetry(room, body, now, publish) {
  fields(body, ['close_id', 'failed_attempt'])
  expect(uuid(body.close_id) && positiveInteger(body.failed_attempt))
  const job = room.evaluation
  expect(job && job.close_id === body.close_id, 'STATE_CONFLICT')
  if (job.attempt === body.failed_attempt + 1) return 200
  expect(job.attempt === body.failed_attempt && job.status === 'failed' && job.attempt < 2 &&
    job.failure_reason !== 'input_limit', 'STATE_CONFLICT')
  job.attempt += 1
  job.status = 'queued'
  job.started = null
  job.calls = 0
  job.lease = null
  job.leaseUntil = null
  delete job.failure_reason
  publish(room, 'verdict.updated', { evaluation: publicEvaluation(room) }, now)
  return 202
}

export function verdictSource(store, room, ref) {
  expect(room.verdict, 'NOT_FOUND')
  const allowed = room.verdict.common_statement_ref_id === ref ||
    room.verdict.issues.some(issue => issue.ref_ids.includes(ref))
  expect(allowed, 'NOT_FOUND')
  const source = evidenceSnapshot(store, room, room.evaluation.through).evidence.find(item => item.ref_id === ref)
  expect(source, 'NOT_FOUND')
  return source
}

const checkpoints = [6000, 14000, 22000]
function timeLimit(provider, input, context, ms, shutdown) {
  const signal = AbortSignal.any([AbortSignal.timeout(ms), shutdown])
  let abort
  const deadline = new Promise((_, reject) => {
    abort = () => reject(Object.assign(new Error('EVALUATION_INTERRUPTED'), { transient: !shutdown.aborted }))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  return Promise.race([
    Promise.resolve().then(() => {
      signal.throwIfAborted()
      return provider(input, { ...context, signal })
    }),
    deadline
  ]).finally(() => signal.removeEventListener('abort', abort))
}

export function createEvaluationWorker({ store, clock, publish, providers, logger }) {
  const pending = new Map()
  const shutdown = new AbortController()
  let stopped = false
  function updateJob(id, lease, edit) {
    if (stopped) return
    return store.transact(() => {
      const room = store.case(id)
      if (room?.evaluation?.lease !== lease) return
      const result = edit(room, room.evaluation)
      store.save(room)
      return result
    })
  }

  async function finish(room, lease) {
    const snapshot = evidenceSnapshot(store, room, room.evaluation.through)
    const provider = providers.get(room.profile)
    let failureReason
    while (!stopped) {
      const callBudget = updateJob(room.id, lease, (_, job) => {
        const now = clock()
        const remaining = job.started + 35_000 - now
        if (job.calls >= 2 || remaining <= 0) return 0
        job.calls += 1
        const time = Math.min(remaining, 15_000)
        job.leaseUntil = now + time + 1000
        return time
      })
      if (!callBudget) break
      try {
        if (!provider) throw new Error('UNAVAILABLE_PROFILE')
        const raw = await timeLimit(provider, snapshot, { mode: 'final', caseId: room.id }, callBudget, shutdown.signal)
        const judgment = commonJudgment(room.evaluation.close_id, raw, snapshot)
        updateJob(room.id, lease, (latest, job) => {
          latest.verdict = judgment
          job.status = 'completed'
          job.lease = null
          publish(latest, 'verdict.updated', { evaluation: publicEvaluation(latest) }, clock())
        })
        return
      } catch (error) {
        failureReason = ['budget_limited', 'input_limit'].includes(error?.reason) ? error.reason : undefined
        if (!error?.transient) break
      }
    }
    updateJob(room.id, lease, (latest, job) => {
      job.status = 'failed'
      job.lease = null
      if (failureReason) job.failure_reason = failureReason
      publish(latest, 'verdict.updated', { evaluation: publicEvaluation(latest) }, clock())
      logger({ event: 'evaluation_failed', profile: latest.profile, attempt: job.attempt })
    })
  }

  async function preview(room) {
    try {
      const provider = providers.get(room.profile)
      if (!provider) return
      const snapshot = evidenceSnapshot(store, room, room.lastSeq)
      const raw = await timeLimit(provider, snapshot, { mode: 'provisional', caseId: room.id }, 3000, shutdown.signal)
      const value = provisionalJudgment(raw, snapshot, room.preparation.judge_style)
      if (stopped) return
      store.transact(() => {
        const latest = store.case(room.id)
        const now = clock()
        if (latest.phase !== 'live' || now >= latest.deadline ||
          (latest.provisional?.evaluated_through_seq ?? 0) >= value.evaluated_through_seq) return
        latest.provisional = value
        publish(latest, 'judgment.provisional', value, now)
        store.save(latest)
      })
    } catch {
      logger({ event: 'provisional_unavailable', profile: room.profile })
    }
  }

  function launch(key, work) {
    const promise = work.catch(() => logger({ event: 'worker_error' })).finally(() => pending.delete(key))
    pending.set(key, promise)
  }

  function tick(caseId) {
    if (stopped) return
    const selected = caseId === undefined ? store.allCases() : [store.case(caseId)]
    for (const initial of selected) {
      if (!initial) continue
      if (caseId === undefined && initial.manualEvaluation) continue
      if (initial.phase === 'preparing' || initial.evaluation?.status === 'completed' ||
        initial.evaluation?.status === 'failed') continue
      const now = clock()
      const dispatch = store.transact(() => {
        const room = store.case(initial.id)
        if (closeDebate(room, now, publish)) store.save(room)
        const job = room.evaluation
        if (job && !pending.has(room.id) && (job.status === 'queued' ||
          (job.status === 'running' && now >= job.leaseUntil))) {
          job.started ??= now
          job.calls ??= 0
          job.lease = randomUUID()
          job.leaseUntil = now + 16_000
          job.status = 'running'
          publish(room, 'verdict.updated', { evaluation: publicEvaluation(room) }, now)
          store.save(room)
          return { room, lease: job.lease }
        }
        if (room.phase !== 'live') return null
        const due = checkpoints.filter(ms => now >= room.started + ms && !room.provisionalTicks.includes(ms))
        if (!due.length) return null
        room.provisionalTicks.push(...due)
        store.save(room)
        return room.lastSeq > (room.provisional?.evaluated_through_seq ?? 0) && !pending.has('preview:' + room.id)
          ? { room } : null
      })
      if (dispatch?.lease) launch(initial.id, finish(dispatch.room, dispatch.lease))
      else if (dispatch) launch('preview:' + initial.id, preview(dispatch.room))
    }
  }
  return { tick, settle: () => Promise.all([...pending.values()]), stop: () => {
    stopped = true
    shutdown.abort()
  } }
}
