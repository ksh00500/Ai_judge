import { openDatabase } from '../../src/server/store/postgres/connection.js'
import { migrateDatabase } from '../../src/server/store/postgres/migrate.js'

let database
try {
  database = openDatabase(process.env.AI_JUDGE_MIGRATION_DATABASE_URL)
  const files = await migrateDatabase(database)
  console.log('적용한 마이그레이션:', files.join(', ') || '없음')
} catch (error) {
  console.error('마이그레이션 실패:', error.code ?? error.name)
  process.exitCode = 1
} finally {
  await database?.close()
}
