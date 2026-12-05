import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { openOperatorSessions } from './operator-sessions.mjs'

let sessions
try {
  const { positionals: [action, user, ...extra], values } = parseArgs({ allowPositionals: true, options: {
    database: { type: 'string', default: './operator-state/sessions.sqlite3' }
  } })
  if (extra.length) throw new Error('Supply one operator, or omit the operator to revoke all sessions.')
  process.umask(0o077)
  sessions = openOperatorSessions(resolve(values.database))
  const result = action === 'status' ? { disabled: sessions.disabled(user) } : sessions.change(action, user)
  console.log(JSON.stringify(result))
} catch (error) {
  console.error('Operator session action failed:', error.code ?? error.message)
  process.exitCode = 1
} finally {
  sessions?.close()
}
