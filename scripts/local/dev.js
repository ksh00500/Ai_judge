import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApplication } from '../../src/server/app.js'

export function localCertificate() {
  const script = fileURLToPath(new URL('./tls.ps1', import.meta.url))
  const payload = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', script], {
    encoding: 'utf8', windowsHide: true
  })
  const { pfx, passphrase, ca } = JSON.parse(payload)
  return { pfx: Buffer.from(pfx, 'base64'), passphrase, ca }
}

async function start() {
  const mode = process.env.AI_JUDGE_MODE ?? 'fixture'
  if (!['fixture', 'openai'].includes(mode)) {
    console.error('AI_JUDGE_MODE는 fixture 또는 openai로 설정해 주세요.')
    process.exitCode = 1
    return
  }
  const openAi = mode === 'openai' ? { apiKey: process.env.OPENAI_API_KEY, project: process.env.OPENAI_PROJECT_ID } : undefined
  if (openAi && (!openAi.apiKey || !openAi.project)) {
    console.error('OpenAI 시험 모드에는 OPENAI_API_KEY와 OPENAI_PROJECT_ID가 필요합니다.')
    process.exitCode = 1
    return
  }
  let application
  try {
    const defaultPath = openAi ? '.local/ai-judge-openai.sqlite' : '.local/ai-judge.sqlite'
    application = createApplication({ databasePath: resolve(process.env.AI_JUDGE_DB_PATH ?? defaultPath), openAi })
    const url = await application.listen(localCertificate(), Number(process.env.AI_JUDGE_PORT ?? 3443))
    console.log('AI Judge  ' + url)
    console.log(openAi ? 'OpenAI API 시험 모드 · 가상 사건 전용' : '가상 사건 검수 모드')
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void application.close())
  } catch (error) {
    await application?.close()
    console.error('로컬 HTTPS 기동 실패:', error.code ?? error.name)
    process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await start()
