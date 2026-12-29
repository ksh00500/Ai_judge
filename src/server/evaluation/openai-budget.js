import { randomUUID } from 'node:crypto'
import caps from '../../shared/contracts/budget.js'

// One unit is one billionth of a US dollar. Rates and limits never use floats.
const limits = { per_case: caps.case_total, per_day: caps.day_total, per_month: caps.month_total }

export function createOpenAiBudget(store, clock) {
  function canCover(caseId, amount, now = clock()) {
    const date = new Date(now)
    const year = date.getUTCFullYear()
    const month = date.getUTCMonth()
    const totals = store.openAiTotals(caseId, Date.UTC(year, month, date.getUTCDate()), Date.UTC(year, month), now - 35_000)
    return Object.entries(limits).every(([scope, limit]) => totals[scope] + amount <= limit)
  }

  function reserve(caseId, amount) {
    return store.transact(() => {
      const now = clock()
      if (!canCover(caseId, amount, now)) return null
      const id = randomUUID()
      store.reserveOpenAi(id, caseId, now, amount)
      return id
    })
  }

  return { canCover, reserve, settle: store.settleOpenAi }
}
