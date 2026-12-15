const inputRejections = new Set([400, 413, 415])

export function auditPublicRequest(write, { requestId, status, outcome, authentication, privateCase }) {
  const shared = { request_id: requestId, occurred_at: new Date().toISOString(), status }
  if (authentication) {
    write({ ...shared, event: 'authentication', action: authentication,
      outcome: outcome ?? (status < 400 ? 'succeeded' : status >= 500 ? 'failed' : 'rejected') })
  }
  if (status === 401 || status === 403 || (status === 404 && privateCase)) {
    // A private 404 deliberately makes missing and unauthorized cases indistinguishable.
    write({ ...shared, event: 'authorization_rejected', outcome: 'rejected' })
  } else if (status === 429) {
    write({ ...shared, event: 'request_limit_rejected', outcome: 'rejected' })
  } else if (inputRejections.has(status)) {
    write({ ...shared, event: 'input_rejected', outcome: 'rejected' })
  }
}
