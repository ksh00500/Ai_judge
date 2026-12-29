import raw from './budget.json' with { type: 'json' }

// All three limits are mandatory. Missing scopes must never disable an admission check.
export function validateBudget(value) {
  const fields = ['case_total', 'day_total', 'month_total']
  if (!value || Object.keys(value).length !== fields.length ||
      fields.some(key => !Object.hasOwn(value, key) || !Number.isSafeInteger(value[key]) || value[key] <= 0)) {
    throw new Error('Invalid Judgefight budget contract')
  }
  return Object.freeze({ ...value })
}

export default validateBudget(raw)
