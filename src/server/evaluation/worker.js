import { setTimeout as delay } from 'node:timers/promises'
import { closeDue } from '../store/postgres/debate.js'
import { claimFinal, claimProvisional, finishFinal, finishProvisional, takeFinalSlot } from '../store/postgres/jobs.js'
import { commonJudgment, provisionalJudgment, presentVerdict, publicFallbackVerdict } from '../judgment/judgment.js'
import { validatePublicAnalysis } from './openai.js'

export function createPublicWorker({ db, provider, logger = () => {}, maxConcurrent = 4, jitter = () => 350 + Math.random() * 400 }) {
  const stop = new AbortController()
  const active = new Set()
  let tracing
  let timer
  async function final(job) {
    const deadline = job.processing_until.getTime()
    let failure = { reason: 'provider_unavailable', transient: true }
    while (!stop.signal.aborted) {
      const remaining = deadline - await db.now()
      if (remaining <= 0) break
      const slot = await takeFinalSlot(db, job)
      if (!slot) break
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(Math.max(1, Math.min(remaining, 15_000)))])
      try {
        const value = await provider(job.data, { mode: 'final', caseId: job.case_id, signal })
        signal.throwIfAborted()
        const raw = validatePublicAnalysis(value, job.data, 'final')
        const verdict = presentVerdict(commonJudgment(job.close_id, raw, job.data, { requireRatio: true }), job.style)
        await finishFinal(db, job, { status: 'completed', verdict })
        return
      } catch (error) {
        if (stop.signal.aborted) return
        failure = error.reason ? error : signal.aborted
          ? { reason: 'provider_unavailable', transient: true }
          : { reason: 'invalid_analysis', transient: false }
        const wait = Math.max(Math.ceil(jitter()), failure.retryAfter ?? 0)
        if (!failure.transient || slot >= 2 || (await db.now()) + wait + 15_000 > deadline) break
        await delay(wait, undefined, { signal: stop.signal })
      }
    }
    if (!stop.signal.aborted) {
      await finishFinal(db, job, { status: 'completed', reason: failure.reason,
        verdict: publicFallbackVerdict(job, failure.reason) })
    }
  }
  async function provisional(entry) {
    const remaining = entry.expires - await db.now()
    if (remaining <= 0 || stop.signal.aborted) return
    const timeout = AbortSignal.timeout(remaining)
    const signal = AbortSignal.any([stop.signal, timeout])
    const started = performance.now()
    try {
      const raw = validatePublicAnalysis(await provider(entry.snapshot,
        { mode: 'provisional', caseId: entry.caseId, signal }), entry.snapshot, 'provisional')
      signal.throwIfAborted()
      const result = provisionalJudgment(raw, entry.snapshot, entry.style, {
        previousHighlights: entry.previousHighlights
      })
      const published = await finishProvisional(db, entry, result)
      logger({ event: 'provisional_result', outcome: published ? 'published' : 'stale',
        elapsed_ms: Math.round(performance.now() - started) })
    } catch (error) {
      if (stop.signal.aborted) return
      logger({ event: 'provisional_result', outcome: timeout.aborted ? 'deadline' : 'failed',
        reason: error.reason ?? 'invalid_analysis', elapsed_ms: Math.round(performance.now() - started) })
    }
  }
  function spawn(work) {
    const promise = work().catch(() => {
      if (!stop.signal.aborted) logger({ event: 'evaluation_worker_failed' })
    }).finally(() => active.delete(promise))
    active.add(promise)
  }
  async function tick({ wait = false } = {}) {
    if (stop.signal.aborted) return
    if (!tracing) {
      tracing = (async () => {
        await closeDue(db)
        if (active.size < maxConcurrent) {
          const job = await claimFinal(db)
          if (job) spawn(() => final(job))
        }
        if (active.size < maxConcurrent) {
          const entry = await claimProvisional(db)
          if (entry) spawn(() => provisional(entry))
        }
      })().finally(() => { tracing = undefined })
    }
    await tracing
    if (wait) await Promise.all(active)
  }
  return {
    tick,
    start(interval = 125) {
      timer ??= setInterval(() => tick().catch(() => logger({ event: 'evaluation_tick_failed' })), interval)
    },
    async close() {
      clearInterval(timer)
      stop.abort()
      await tracing?.catch(() => {})
      await Promise.all(active)
    }
  }
}
