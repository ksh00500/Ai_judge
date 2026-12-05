import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const validUser = value => typeof value === 'string' && /^[a-zA-Z0-9_.@-]{1,128}$/.test(value)
const validCookie = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
const digest = value => createHash('sha256').update(value).digest('hex')
const lifetime = 2 * 60 * 60 * 1000
const globalIdentity = '*'

export function openOperatorSessions(filename, clock = Date.now) {
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS operator_revocation (
      identity TEXT PRIMARY KEY, revoked_at INTEGER NOT NULL, disabled INTEGER NOT NULL CHECK(disabled IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS operator_session (
      token_hash TEXT PRIMARY KEY, identity TEXT NOT NULL, verified_after INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS operator_session_identity ON operator_session (identity);
    CREATE INDEX IF NOT EXISTS operator_session_expiration ON operator_session (expires_at);
  `)
  const readPolicy = db.prepare('SELECT revoked_at,disabled FROM operator_revocation WHERE identity=?')
  const readSession = db.prepare('SELECT identity,verified_after,expires_at FROM operator_session WHERE token_hash=?')
  const save = db.prepare('INSERT INTO operator_session VALUES (?,?,?,?)')
  const deleteExpired = db.prepare('DELETE FROM operator_session WHERE expires_at<=?')
  const deleteUserSessions = db.prepare('DELETE FROM operator_session WHERE identity=?')
  const savePolicy = db.prepare(`INSERT INTO operator_revocation VALUES (?,?,?) ON CONFLICT(identity) DO UPDATE
    SET revoked_at=max(revoked_at,excluded.revoked_at), disabled=excluded.disabled`)

  const epochAllows = (identity, verifiedAfter) => {
    const policy = readPolicy.get(identity)
    const global = readPolicy.get(globalIdentity)
    return !policy?.disabled && verifiedAfter > Math.max(policy?.revoked_at ?? -1, global?.revoked_at ?? -1)
  }
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  return {
    disabled(user) {
      if (!validUser(user)) throw new Error('Invalid operator identity.')
      return Boolean(readPolicy.get(digest(user))?.disabled)
    },
    // The ingress calls this only after Authelia accepts a fresh second factor.
    issue(user, verificationStartedAt) {
      const now = clock()
      if (!validUser(user) || !Number.isSafeInteger(verificationStartedAt) ||
          verificationStartedAt > now || verificationStartedAt <= now - lifetime) return null
      return transaction(() => {
        const identity = digest(user)
        if (!epochAllows(identity, verificationStartedAt)) return null
        const token = randomBytes(32).toString('base64url')
        deleteExpired.run(now)
        save.run(digest(token), identity, verificationStartedAt, verificationStartedAt + lifetime)
        return token
      })
    },
    accepts(user, token) {
      if (!validUser(user) || !validCookie(token)) return false
      const identity = digest(user)
      const session = readSession.get(digest(token))
      return Boolean(session && session.identity === identity && session.expires_at > clock() &&
        epochAllows(identity, session.verified_after))
    },
    change(action, user) {
      if (!['revoke', 'disable', 'enable'].includes(action) ||
          (user === undefined ? action !== 'revoke' : !validUser(user))) throw new Error('Invalid operator session action.')
      const identity = user === undefined ? globalIdentity : digest(user)
      return transaction(() => {
        const now = clock()
        const disabled = action === 'disable' || (action === 'revoke' && Boolean(readPolicy.get(identity)?.disabled))
        savePolicy.run(identity, now, Number(disabled))
        deleteExpired.run(now)
        const expired = identity === globalIdentity
          ? db.prepare('DELETE FROM operator_session').run().changes
          : deleteUserSessions.run(identity).changes
        return { action, scope: user === undefined ? 'all_operators' : 'operator', sessions_ended: expired, disabled }
      })
    },
    close: () => db.close()
  }
}

export const operatorSessionCookie = '__Host-judge-operator'

export function operatorTicketHeader(token) {
  return `${operatorSessionCookie}=${token}; Max-Age=${lifetime / 1000}; Path=/; Secure; HttpOnly; SameSite=Strict`
}
