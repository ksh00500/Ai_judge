import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// Small, synchronous transactions keep the local single-process service's commit order explicit.
export function openStore(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true })
  db.exec('PRAGMA busy_timeout=2000')
  if (path !== ':memory:') db.exec('PRAGMA journal_mode=WAL')
  function transact(work) {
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
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version
    if (version > 3) throw new Error('Unsupported local database version')
    if (!version) transact(() => db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, created INTEGER NOT NULL, used INTEGER NOT NULL, revoked INTEGER
      );
      CREATE TABLE cases (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES sessions(id), create_id TEXT NOT NULL,
        body TEXT NOT NULL, UNIQUE (owner, create_id)
      );
      CREATE TABLE messages (
        case_id TEXT NOT NULL REFERENCES cases(id), seq INTEGER NOT NULL, side TEXT NOT NULL,
        client_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (case_id, seq),
        UNIQUE (case_id, side, client_id)
      );
      CREATE TABLE events (
        case_id TEXT NOT NULL REFERENCES cases(id), id INTEGER NOT NULL, type TEXT NOT NULL,
        body TEXT NOT NULL, PRIMARY KEY (case_id, id)
      );
      PRAGMA user_version=2;
    `))
    if (version === 1) transact(() => db.exec(`
      ALTER TABLE sessions ADD COLUMN revoked INTEGER;
      PRAGMA user_version=2;
    `))
    if (version < 3) transact(() => db.exec(`
      CREATE TABLE openai_project (singleton INTEGER PRIMARY KEY CHECK (singleton=1), project_id TEXT NOT NULL);
      CREATE TABLE openai_spend (
        id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), admitted INTEGER NOT NULL,
        reserved INTEGER NOT NULL, settled INTEGER
      );
      CREATE INDEX openai_spend_by_case ON openai_spend(case_id);
      CREATE INDEX openai_spend_by_time ON openai_spend(admitted);
      PRAGMA user_version=3;
    `))
  } catch (error) {
    db.close()
    throw error
  }

  const readBody = (sql, ...args) => {
    const row = db.prepare(sql).get(...args)
    return row ? JSON.parse(row.body) : null
  }
  return {
    transact,
    close: () => db.close(),
    case: id => readBody('SELECT body FROM cases WHERE id=?', id),
    created: (owner, id) => readBody('SELECT body FROM cases WHERE owner=? AND create_id=?', owner, id),
    allCases: () => db.prepare('SELECT body FROM cases').all().map(row => JSON.parse(row.body)),
    insertCase: (room, owner, createId) =>
      db.prepare('INSERT INTO cases VALUES (?,?,?,?)').run(room.id, owner, createId, JSON.stringify(room)),
    save: room => db.prepare('UPDATE cases SET body=? WHERE id=?').run(JSON.stringify(room), room.id),
    session: id => db.prepare('SELECT created,used,revoked FROM sessions WHERE id=?').get(id),
    newSession: (id, now) => db.prepare('INSERT INTO sessions (id,created,used) VALUES (?,?,?)').run(id, now, now),
    touchSession: (id, now) => db.prepare('UPDATE sessions SET used=? WHERE id=? AND revoked IS NULL').run(now, id),
    revokeSession: (id, now) => db.prepare('UPDATE sessions SET revoked=? WHERE id=? AND revoked IS NULL').run(now, id),
    bindOpenAiProject: id => transact(() => {
      db.prepare('INSERT OR IGNORE INTO openai_project VALUES (1,?)').run(id)
      return db.prepare('SELECT project_id FROM openai_project WHERE singleton=1').get().project_id === id
    }),
    openAiTotals: (caseId, day, month, recent) => db.prepare(`SELECT
      (SELECT COALESCE(SUM(COALESCE(settled,reserved)),0) FROM openai_spend WHERE case_id=?) AS per_case,
      (SELECT COALESCE(SUM(COALESCE(settled,reserved)),0) FROM openai_spend
        WHERE admitted>=? OR (admitted>=? AND settled IS NULL)) AS per_day,
      (SELECT COALESCE(SUM(COALESCE(settled,reserved)),0) FROM openai_spend
        WHERE admitted>=? OR (admitted>=? AND settled IS NULL)) AS per_month`
    ).get(caseId, day, recent, month, recent),
    reserveOpenAi: (id, caseId, admitted, amount) =>
      db.prepare('INSERT INTO openai_spend (id,case_id,admitted,reserved) VALUES (?,?,?,?)').run(id, caseId, admitted, amount),
    settleOpenAi: (id, amount) =>
      db.prepare('UPDATE openai_spend SET settled=? WHERE id=? AND settled IS NULL').run(amount, id),
    priorMessage: (id, side, client) => readBody('SELECT body FROM messages WHERE case_id=? AND side=? AND client_id=?', id, side, client),
    insertMessage: (id, message) =>
      db.prepare('INSERT INTO messages VALUES (?,?,?,?,?)').run(id, message.seq, message.author_side, message.client_message_id, JSON.stringify(message)),
    messages: (id, from, through, limit) => db.prepare(
      'SELECT body FROM messages WHERE case_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT ?'
    ).all(id, from, through, limit).map(row => JSON.parse(row.body)),
    insertEvent: (id, event, retention) => {
      db.prepare('INSERT INTO events VALUES (?,?,?,?)').run(id, event.id, event.type, JSON.stringify(event.data))
      db.prepare('DELETE FROM events WHERE case_id=? AND id<=?').run(id, event.id - retention)
    },
    events: (id, after) => db.prepare('SELECT id,type,body FROM events WHERE case_id=? AND id>? ORDER BY id')
      .all(id, after).map(row => ({ id: row.id, type: row.type, data: JSON.parse(row.body) })),
    firstEvent: id => db.prepare('SELECT MIN(id) AS first FROM events WHERE case_id=?').get(id).first
  }
}
