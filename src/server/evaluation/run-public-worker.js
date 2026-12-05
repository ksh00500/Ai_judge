import { openDatabase } from '../store/postgres/connection.js'
import { createPostgresBudget } from '../store/postgres/budget.js'
import { initialParticipantLimits } from '../store/postgres/participant-meter.js'
import { createPublicOpenAiProvider } from './openai.js'
import { createPublicWorker } from './worker.js'

export async function runPublicWorker(fixtureProvider) {
  let db
  try {
    const mode = process.env.AI_JUDGE_PUBLIC_EVALUATOR
    if (mode !== 'openai' && (mode !== 'fixture' || !fixtureProvider)) {
      throw new Error('지원되는 평가 모드가 필요합니다.')
    }
    if (mode === 'openai' && process.env.AI_JUDGE_OPENAI_COUNT_VERIFIED !== '1') {
      throw new Error('실제 호출 전에 입력 토큰 계수 과금을 확인해야 합니다.')
    }
    db = openDatabase(process.env.AI_JUDGE_WORKER_DATABASE_URL)
    const project = process.env.OPENAI_PROJECT_ID
    const logger = event => console.log(JSON.stringify(event))
    const provider = mode === 'fixture' ? fixtureProvider : createPublicOpenAiProvider({
      apiKey: process.env.OPENAI_API_KEY, project,
      budget: createPostgresBudget(db, project, { participantLimits: initialParticipantLimits }), logger
    })
    const worker = createPublicWorker({ db, provider, logger })
    await worker.tick()
    worker.start()
    console.log('AI Judge 공개형 평가 워커 기동 · ' + mode)
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => void worker.close().then(() => db.close()))
    }
  } catch (error) {
    console.error('공개형 평가 워커 기동 실패:', error.code ?? error.name)
    await db?.close()
    process.exitCode = 1
  }
}
