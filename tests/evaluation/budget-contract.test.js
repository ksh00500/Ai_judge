import test from 'node:test'
import assert from 'node:assert/strict'
import budget, { validateBudget } from '../../src/shared/contracts/budget.js'

test('a missing, non-integer or unknown budget cap cannot disable admission checks', () => {
  assert.deepEqual(budget, { case_total: 2_000_000_000, day_total: 20_000_000_000, month_total: 9_000_000_000 })
  for (const invalid of [null, {}, { ...budget, unexpected: 1 }, { ...budget, day_total: 0 },
    { ...budget, day_total: -1 }, { ...budget, day_total: '9' }, { ...budget, case_total: 1.5 },
    { ...budget, month_total: Number.MAX_SAFE_INTEGER + 1 }, { ...budget, month_total: undefined }]) {
    assert.throws(() => validateBudget(invalid), /budget contract/)
  }
  assert.ok(Object.isFrozen(budget))
})
