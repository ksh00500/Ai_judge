import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'

export async function migrateDatabase(db) {
  const location = new URL('./migrations/', import.meta.url)
  const names = (await readdir(location)).filter(name => /^\d{3}_[a-z_]+\.sql$/.test(name)).sort()
  const files = await Promise.all(names.map(async name => {
    const sql = await readFile(new URL(name, location), 'utf8')
    return { name, sql, digest: createHash('sha256').update(sql).digest('hex') }
  }))
  return db.transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['ai-judge-migrations:' + db.schema])
    await client.query('CREATE SCHEMA IF NOT EXISTS "' + db.schema + '"')
    await client.query('CREATE TABLE IF NOT EXISTS applied_migration (name text PRIMARY KEY, digest text NOT NULL)')
    const { rows } = await client.query('SELECT name, digest FROM applied_migration ORDER BY name')
    if (rows.some((row, index) => row.name !== files[index]?.name || row.digest !== files[index]?.digest)) {
      throw new Error('적용된 마이그레이션 기록이 현재 파일과 다릅니다.')
    }
    const pending = files.slice(rows.length)
    for (const file of pending) {
      await client.query(file.sql)
      await client.query('INSERT INTO applied_migration VALUES ($1, $2)', [file.name, file.digest])
    }
    return pending.map(file => file.name)
  })
}
