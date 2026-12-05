import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openStore } from '../../src/server/store/sqlite.js'

test('TC-009 and TC-019: initialization, rollback, and reopen preserve records', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ai-judge-test-'))
  const path = join(directory, 'fixture.sqlite')
  let store
  try {
    store = openStore(path)
    store.newSession('fixture-session', 1000)
    assert.throws(() => store.transact(() => {
      store.insertCase({ id: 'partial' }, 'fixture-session', 'partial')
      throw new Error('fixture rollback')
    }))
    assert.equal(store.case('partial'), null)
    store.insertCase({ id: 'case-a', title: '가상 사건' }, 'fixture-session', 'first')
    store.close()
    const old = new DatabaseSync(path)
    try {
      old.exec('DROP TABLE openai_spend; DROP TABLE openai_project; ALTER TABLE sessions DROP COLUMN revoked; PRAGMA user_version=1')
    }
    finally { old.close() }
    store = openStore(path)
    assert.equal(store.session('fixture-session').revoked, null)
    assert.deepEqual(store.case('case-a'), { id: 'case-a', title: '가상 사건' })
    assert.equal(store.allCases().length, 1)
  } finally {
    store?.close()
    for (const file of [path, path + '-shm', path + '-wal']) rmSync(file, { force: true })
    rmdirSync(directory)
  }
})
