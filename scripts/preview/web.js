import { openDatabase } from '../../src/server/store/postgres/connection.js'
import { createPublicApplication } from '../../src/server/public-app.js'
import { constantMatch } from '../../src/server/public-api/common.js'
import { localCertificate } from '../local/dev.js'

let db
try {
  db = openDatabase(process.env.AI_JUDGE_WEB_DATABASE_URL)
  const operatorToken = process.env.AI_JUDGE_PREVIEW_OPERATOR_TOKEN
  const app = await createPublicApplication({ db, evaluationMode: process.env.AI_JUDGE_PUBLIC_EVALUATOR,
    publicationReady: () => process.env.AI_JUDGE_PUBLIC_RESTORE_PENDING !== '1',
    auditLogger: event => console.log(JSON.stringify(event)),
    // An isolated preview credential. A deployed service supplies an authenticated operator authorizer.
    authorizeOperator: request => constantMatch(request.headers.authorization, operatorToken && 'Bearer ' + operatorToken)
      ? 'preview-operator' : null })
  console.log(await app.listen(localCertificate(), Number(process.env.AI_JUDGE_PORT ?? 3443)))
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app.close().then(() => db.close()))
} catch (error) {
  console.error('공개형 검수 웹 기동 실패:', error.code ?? error.name)
  await db?.close()
  process.exitCode = 1
}
