import { readFile } from 'node:fs/promises'
import { openDatabase } from '../../src/server/store/postgres/connection.js'
import { createPostgresBudget } from '../../src/server/store/postgres/budget.js'

const [command, argument, ...extra] = process.argv.slice(2)
let db
try {
  if (extra.length || !['list','apply'].includes(command) || (command === 'apply' && !argument)) {
    throw new Error('usage')
  }
  const project = process.env.OPENAI_PROJECT_ID
  if (!/^proj_[A-Za-z0-9_-]+$/.test(project ?? '')) throw new Error('project')
  db = openDatabase(process.env.AI_JUDGE_RECONCILIATION_DATABASE_URL)
  const budget = createPostgresBudget(db, project)
  if (command === 'list') {
    console.log(JSON.stringify(await budget.pending(argument ?? null), null, 2))
  } else {
    const input = JSON.parse((await readFile(argument, 'utf8')).replace(/^\uFEFF/, ''))
    const status = await budget.reconcile(input, process.env.AI_JUDGE_RECONCILIATION_OPERATOR)
    console.log(JSON.stringify({ status }))
    if (!['reconciled','already_reconciled'].includes(status)) process.exitCode = 2
  }
} catch {
  console.error('비용 대사 실패. 프로젝트·DB 연결·입력 또는 list [cursor] / apply <evidence.json> 명령을 확인해 주세요.')
  process.exitCode = 1
} finally {
  await db?.close()
}
