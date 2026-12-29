import assert from 'node:assert/strict'
import { publicFixture } from './public-fixture.js'

// Only the external identity exchange is stubbed. Cookies, one-time state, roles,
// database locks, timers and the rest of the HTTP pipeline run normally.
export async function members(options = {}) {
  let subject
  const project = 'proj_debate_synthetic'
  const membership = { project, email: options.email, adminSubjects: new Set(['staff']), provider: {
    authorizationUrl: ({ state }) => '/api/v2/auth/callback?state=' + state + '&code=' + subject,
    exchange: async ({ code }) => code
  } }
  const f = await publicFixture({ ...options, membership })
  return { ...f, project, identity: name => { subject = name },
    async login(name) {
      const user = f.browser()
      subject = name
      const step = await user.send('/auth/google')
      assert.equal(step.status, 303)
      const result = await user.send(step.headers.location.slice('/api/v2'.length))
      assert.equal(result.headers.location, '/')
      return user
    } }
}
