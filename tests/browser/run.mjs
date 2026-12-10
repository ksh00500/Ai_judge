import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createApplication } from '../../src/server/app.js'
import { evaluateFixture } from '../../src/server/fixtures/refund.js'
import { openStore } from '../../src/server/store/sqlite.js'
import { createOpenAiBudget } from '../../src/server/evaluation/openai-budget.js'
import { localCertificate } from '../../scripts/local/dev.js'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.AI_JUDGE_PLAYWRIGHT_PATH ?? 'playwright')
const browser = await chromium.launch({
  headless: true, executablePath: process.env.AI_JUDGE_BROWSER_PATH || undefined,
  args: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding']
})
const browserErrors = []
const logs = []
const tls = localCertificate()
const evidence = process.env.AI_JUDGE_EVIDENCE_DIR ? resolve(process.env.AI_JUDGE_EVIDENCE_DIR) : null
if (evidence) mkdirSync(evidence, { recursive: true })

async function seat(mobile = false) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: mobile ? { width: 390, height: 844 } : { width: 1180, height: 900 },
    reducedMotion: mobile ? 'reduce' : 'no-preference'
  })
  await context.addInitScript(() => {
    window.firstCardAt = {}
    const observer = new MutationObserver(mutations => {
      for (const mutation of mutations) for (const node of mutation.addedNodes) {
        if (!(node instanceof HTMLElement)) continue
        const hits = node.matches('.paper[data-seq]') ? [node] : [...node.querySelectorAll('.paper[data-seq]')]
        for (const hit of hits) {
          if (hit.getClientRects().length) window.firstCardAt[hit.dataset.seq] ??= performance.timeOrigin + performance.now()
        }
      }
    })
    observer.observe(document, { childList: true, subtree: true })
  })
  const page = await context.newPage()
  page.on('pageerror', error => browserErrors.push(error.message))
  return { context, page }
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
async function setup(application, title, mobile = false, withMaterials = false) {
  const url = await application.listen(tls)
  const a = await seat()
  const b = await seat(mobile)
  await a.page.goto(url)
  await a.page.getByLabel('사건 제목').fill(title)
  await button(a.page, '사건 만들기').click()
  await button(a.page, '초대 코드 발급').click()
  const link = a.page.getByLabel('참가 링크')
  await link.waitFor()
  const joinLink = await link.inputValue()
  const code = await a.page.getByLabel('초대 코드').inputValue()
  await b.page.goto(joinLink)
  await b.page.getByLabel('초대 코드').fill(code)
  await button(b.page, '참가하기').click()
  await button(b.page, '준비 완료').waitFor()
  if (withMaterials) {
    await a.page.getByLabel('판사', { exact: true }).selectOption('detective')
    await a.page.getByLabel('제3자 의견').fill('가상 참고인이 예약 내용을 확인했어요.')
    await a.page.getByLabel('작성자와 사건의 관계').fill('공동 예약에 참여한 친구')
    await a.page.getByLabel('양쪽이 인정하는 내용').fill('가상 예약금을 냈어요.')
    await button(a.page, '자료 저장').click()
    await button(a.page, '이 문구 확인').click()
    await button(b.page, '이 문구 확인').click()
    await b.page.getByText('공동 문구 확인 · A 완료 · B 완료').waitFor()
  }
  await Promise.all([a, b].map(({ page }) => button(page, '준비 완료').click()))
  await Promise.all([a, b].map(({ page }) => page.locator('#clock').waitFor()))
  const clocks = await Promise.all([a, b].map(({ page }) =>
    page.locator('#clock').evaluate(node => ({ text: node.textContent, deadline: node.dataset.deadline }))))
  assert.equal(clocks[0].deadline, clocks[1].deadline)
  const seconds = value => Number(value.slice(-2))
  assert(Math.abs(seconds(clocks[0].text) - seconds(clocks[1].text)) <= 1)
  const id = new URL(joinLink).searchParams.get('case')
  return { a, b, url, code, id, deadline: clocks[0].deadline }
}

async function deliver(sender, receiver, sentence, expectedSide) {
  const response = sender.waitForResponse(entry =>
    entry.request().method() === 'POST' && entry.url().endsWith('/messages'))
  await sender.getByLabel('보낼 문장').fill(sentence)
  await button(sender, '보내기').click()
  const received = await response
  assert.equal(received.status(), 201)
  const item = await received.json()
  assert.equal(item.author_side, expectedSide)
  const card = receiver.locator('.court-side.side-' + expectedSide.toLowerCase() + ' .paper[data-seq="' + item.seq + '"]')
  await card.waitFor({ state: 'visible' })
  assert.equal(await card.count(), 1)
  assert.equal(await card.locator('p').textContent(), sentence)
  const seen = await receiver.evaluate(seq => window.firstCardAt[seq], item.seq)
  assert(Number.isFinite(seen), 'missing display time')
  const delta = seen - Date.parse(item.accepted_at)
  assert(delta >= 0, 'server/browser clock mismatch in local run')
  return delta
}

async function sequence(page) {
  await button(page, '접수 기록').click()
  const dialog = page.getByRole('dialog')
  const values = await dialog.locator('li[data-seq]').evaluateAll(items => items.map(item => Number(item.dataset.seq)))
  await button(dialog, '닫기').click()
  return values
}

async function checkLogout() {
  const app = createApplication({ automatic: false, logger: () => {} })
  let run
  try {
    run = await setup(app, '로그아웃 · 가상 검수')
    const { a, b } = run
    const secondTab = await a.context.newPage()
    const eventConnection = secondTab.waitForResponse(response => response.url().includes('/events?after='))
    await secondTab.goto(a.page.url())
    await eventConnection
    await deliver(a.page, b.page, '로그아웃 전 접수 문장', 'A')
    await secondTab.locator('.paper[data-seq="1"]').waitFor()
    await a.page.getByLabel('보낼 문장').fill('전송하지 않은 가상 초안')
    a.page.once('dialog', dialog => dialog.dismiss())
    await button(a.page, '로그아웃').click()
    await a.page.getByLabel('보낼 문장').waitFor()
    a.page.once('dialog', dialog => dialog.accept())
    await button(a.page, '로그아웃').click()
    for (const page of [a.page, secondTab]) {
      await page.getByRole('heading', { name: '로그아웃했어요' }).waitFor()
      assert.equal(new URL(page.url()).searchParams.has('case'), false)
      assert.equal(await page.getByText('로그아웃 전 접수 문장', { exact: true }).count(), 0)
      assert.equal(await page.getByLabel('보낼 문장').count(), 0)
    }
    assert.equal((await a.context.cookies()).some(cookie => cookie.name === 'aj_session'), false)
    assert.deepEqual(await sequence(b.page), [1])
    await a.page.getByRole('link', { name: '새로 시작' }).click()
    await a.page.getByLabel('사건 제목').waitFor()
    assert.equal((await a.page.request.get(run.url + '/api/v1/cases/' + run.id)).status(), 404)
    console.log('PASS ASVS 7.4.4/14.3.1: logout clears both tabs and preserves the other participant’s record.')
  } finally {
    try {
      if (run) await Promise.all([run.a.context.close(), run.b.context.close()])
    } finally { await app.close() }
  }
}

async function checkDelayedReview() {
  let now = Date.now()
  let resolveFinal
  const finalGate = new Promise(resolve => { resolveFinal = resolve })
  const app = createApplication({ automatic: false, clock: () => now, logger: () => {},
    provider: async (snapshot, { mode }) => {
      if (mode === 'final') await finalGate
      return evaluateFixture(snapshot)
    } })
  let run
  try {
    run = await setup(app, '판결 지연 · 가상 검수')
    const { a, b } = run
    await deliver(a.page, b.page, 'A측 가상 근거', 'A')
    await deliver(b.page, a.page, 'B측 가상 근거', 'B')
    const deadline = Date.parse(run.deadline)
    now = deadline + 5000
    app.worker.tick()
    await a.page.getByRole('heading', { name: '양쪽 근거를 대조하고 있어요' }).waitFor()
    const time = await a.page.locator('#review-time').textContent()
    assert(Number(time.slice(-2)) <= 10)
    now = deadline + 15_200
    await a.page.reload()
    await a.page.getByRole('heading', { name: '판결문을 준비하는 중이에요' }).waitFor()
    assert.equal(await a.page.locator('#review-time').textContent(), '00:00')
    assert.equal(await a.page.getByRole('heading', { name: 'AI 판결문' }).count(), 0)
    resolveFinal()
    await app.worker.settle()
    await a.page.getByRole('heading', { name: 'AI 판결문' }).waitFor()
    assert.deepEqual(await a.page.locator('.archive li[data-seq]').evaluateAll(items =>
      items.map(item => Number(item.dataset.seq))), [1, 2])
    console.log('PASS UI-006: pending verdict stayed visible after 15 seconds and recovered after reload.')
  } finally {
    resolveFinal()
    try {
      if (run) await Promise.all([run.a.context.close(), run.b.context.close()])
    } finally { await app.close() }
  }
}

async function checkOpenAiBudgetLimit() {
  let now = Date.now()
  let requests = 0
  const folder = mkdtempSync(join(tmpdir(), 'aj-browser-openai-'))
  const databasePath = join(folder, 'budget.sqlite')
  const app = createApplication({ databasePath, automatic: false, clock: () => now, logger: () => {},
    openAi: { apiKey: 'example-key', project: 'proj_example', transport: async () => {
      requests += 1
      throw new Error('Blocked case must not contact the provider')
    } } })
  let run
  try {
    run = await setup(app, '사용 한도 · 가상 검수', true)
    const { a, b } = run
    await a.page.getByText('시험 모드입니다. 입력한 자료는 OpenAI로 전송되니 개인정보 없이 가상 사례만 입력해 주세요.').waitFor()
    await deliver(a.page, b.page, 'A측의 접수 기록', 'A')
    const ledger = openStore(databasePath)
    try { assert(createOpenAiBudget(ledger, () => now).reserve(run.id, 2_000_000_000)) }
    finally { ledger.close() }
    now = Date.parse(run.deadline)
    app.worker.tick()
    await app.worker.settle()
    for (const { page } of [a, b]) {
      await page.getByRole('heading', { name: 'AI 검토 사용 한도에 도달했어요' }).waitFor()
      assert.equal(await page.getByRole('heading', { name: 'AI 판결문' }).count(), 0)
      assert.deepEqual(await page.locator('.archive li[data-seq]').evaluateAll(items =>
        items.map(item => Number(item.dataset.seq))), [1])
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    }
    if (evidence) await b.page.screenshot({ path: join(evidence, 'openai-budget-limit.png'), fullPage: true })
    assert.equal(requests, 0)
    console.log('PASS TC-031/037: explicit OpenAI test mode and budget block preserved records without a provider request.')
  } finally {
    try {
      if (run) await Promise.all([run.a.context.close(), run.b.context.close()])
    } finally {
      await app.close()
      rmSync(folder, { recursive: true, force: true })
    }
  }
}

try {
  await checkLogout()
  await checkDelayedReview()
  await checkOpenAiBudgetLimit()
  const folder = mkdtempSync(join(tmpdir(), 'aj-browser-'))
  const path = join(folder, 'user-journey.sqlite')
  const app = createApplication({ databasePath: path, logger: row => logs.push(row) })
  let run
  try {
    run = await setup(app, '공동 숙소 예약금 환불', true, true)
    const { a, b } = run
    const field = a.page.getByLabel('보낼 문장')
    await field.fill('가상 입력기 동작')
    await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    assert.equal(await a.page.locator('.paper').count(), 0)
    await deliver(a.page, b.page, '예약금을 먼저 냈어요.', 'A')
    await deliver(b.page, a.page, '취소 규정을 확인했어요.', 'B')
    await deliver(a.page, b.page, '분담을 약속한 기록이 있어요.', 'A')
    for (const { page } of [a, b]) {
      assert.equal(await page.locator('.court .side-a .paper').first().getAttribute('data-seq'), '3')
      const left = await page.locator('.court-side.side-a').boundingBox()
      const right = await page.locator('.court-side.side-b').boundingBox()
      assert(left.x < right.x)
    }
    if (evidence) await a.page.screenshot({ path: join(evidence, 'debate.png'), fullPage: true })
    await b.page.reload()
    await b.page.locator('.paper[data-seq="3"]').waitFor()
    assert.equal(await b.page.locator('#clock').getAttribute('data-deadline'), run.deadline)
    assert.deepEqual(await sequence(b.page), [1, 2, 3])
    assert.equal(await b.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await Promise.all([a, b].map(({ page }) => page.locator('#review').waitFor({ timeout: 40_000 })))
    for (const { page } of [a, b]) {
      assert.deepEqual(await page.locator('#review .review-side.side-a .paper').evaluateAll(items =>
        items.map(item => Number(item.dataset.seq))), [3, 1])
      assert.deepEqual(await page.locator('#review .review-side.side-b .paper').evaluateAll(items =>
        items.map(item => Number(item.dataset.seq))), [2])
      assert.equal(await page.getByRole('heading', { name: 'AI 판결문' }).count(), 0)
    }
    await a.page.waitForFunction(() => Number(document.getElementById('review-time')?.textContent.slice(-2)) <= 10)
    if (evidence) await a.page.screenshot({ path: join(evidence, 'review-15s.png'), fullPage: true })
    await b.page.reload()
    await b.page.locator('#review .review-side.side-a .paper[data-seq="3"]').waitFor()
    const reviewSeconds = await Promise.all([a, b].map(async ({ page }) => Number((await page.locator('#review-time').textContent()).slice(-2))))
    assert(Math.abs(reviewSeconds[0] - reviewSeconds[1]) <= 1)
    assert(reviewSeconds[1] < 15)
    assert.equal(await b.page.locator('.review-needle').evaluate(node => getComputedStyle(node).visibility), 'hidden')
    assert.equal(await b.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    if (evidence) await b.page.screenshot({ path: join(evidence, 'review-15s-mobile.png'), fullPage: true })
    await Promise.all([a, b].map(async ({ page }, index) => {
      try {
        await page.getByRole('heading', { name: 'AI 판결문' }).waitFor({ timeout: 40_000 })
      } catch (error) {
        const endpoint = run.url + '/api/v1/cases/' + run.id + '/verdict'
        const response = await page.request.get(endpoint, { timeout: 2_000 }).catch(() => null)
        const status = response?.ok() ? await response.json() : null
        console.error('Verdict wait diagnostic', { side: index === 0 ? 'A' : 'B', http: response?.status(),
          phase: status?.phase, evaluation: status?.evaluation?.status, ui: await page.locator('#ruling h2').allTextContents(),
          browserErrorCount: browserErrors.length })
        throw error
      }
    }))
    assert(Date.now() >= Date.parse(run.deadline) + 15_000 - 100)
    for (const { page } of [a, b]) {
      assert.equal(await page.getByText('A측 60', { exact: true }).count(), 1)
      assert.equal(await page.getByText('B측 40', { exact: true }).count(), 1)
      assert.equal(await page.locator('#ruling').getByText('탐정 판사', { exact: true }).count(), 1)
    }
    const citation = button(a.page, '근거 보기').nth(1)
    await citation.focus()
    await a.page.keyboard.press('Enter')
    const modal = a.page.getByRole('dialog')
    await modal.getByText('예약금을 먼저 냈어요.', { exact: true }).waitFor()
    await a.page.keyboard.press('Escape')
    assert.equal(await citation.evaluate(element => document.activeElement === element), true)
    if (evidence) await a.page.screenshot({ path: join(evidence, 'verdict.png'), fullPage: true })
    const outsider = await seat()
    try {
      await outsider.page.goto(run.url)
      const denied = await outsider.context.request.get(run.url + '/api/v1/cases/' + run.id + '/verdict/sources/m-1')
      assert.equal(denied.status(), 404)
    } finally { await outsider.context.close() }
    assert(!JSON.stringify(logs).includes(run.code))
    assert(!JSON.stringify(logs).includes('예약금을 먼저 냈어요.'))
    await app.close()
    const persisted = openStore(path)
    try {
      const room = persisted.case(run.id)
      assert.equal(room.lastSeq, 3)
      assert.equal(room.phase, 'closed')
      assert.equal(room.verdict.judgment_id, room.evaluation.close_id)
      assert.equal(persisted.messages(run.id, 0, 3, 10).length, 3)
    } finally { persisted.close() }
    console.log('PASS TC-006/007/014/015/017/021 and UI-006: 30-second round, 15-second review, recovery, persisted judgment and citation.')
  } finally {
    await app.close()
    if (run) await Promise.all([run.a.context.close(), run.b.context.close()])
    for (const name of ['user-journey.sqlite', 'user-journey.sqlite-shm', 'user-journey.sqlite-wal']) {
      rmSync(join(folder, name), { force: true })
    }
    rmdirSync(folder)
  }

  const samples = []
  const expected = Array.from({ length: 10 }, (_, index) => index + 1)
  for (let start = 0; start < 10; start += 5) {
    const batch = []
    try {
      for (let caseNumber = start + 1; caseNumber <= start + 5; caseNumber++) {
        const application = createApplication({ logger: () => {} })
        const entry = { application, caseNumber, run: null }
        batch.push(entry)
        const run = await setup(application, '가상 환불 검수 ' + caseNumber)
        entry.run = run
        for (const seq of expected) {
          const fromA = seq % 2 === 1
          const time = await deliver(fromA ? run.a.page : run.b.page, fromA ? run.b.page : run.a.page,
            '검수 문장 ' + seq, fromA ? 'A' : 'B')
          samples.push({ case_number: caseNumber, seq, latency_ms: time })
        }
        assert.deepEqual(await sequence(run.a.page), expected)
        assert.deepEqual(await sequence(run.b.page), expected)
      }
      await Promise.all(batch.map(async ({ caseNumber, run }) => {
        for (const { page } of [run.a, run.b]) {
          await page.getByRole('heading', { name: 'AI 판결문' }).waitFor({ timeout: 55_000 })
          assert.deepEqual(await page.locator('.archive li[data-seq]').evaluateAll(items =>
            items.map(item => Number(item.dataset.seq))), expected)
        }
        console.log('PASS TC-018 case ' + caseNumber + ' · completed 30-second round, 10 accepted, 0 missing, 0 duplicate')
      }))
    } finally {
      await Promise.all(batch.map(async ({ application, run }) => {
        try {
          if (run) await Promise.all([run.a.context.close(), run.b.context.close()])
        } finally { await application.close() }
      }))
    }
  }
  const sorted = samples.map(sample => sample.latency_ms).sort((a, b) => a - b)
  const p95 = sorted[Math.ceil(sorted.length * .95) - 1]
  const summary = { cases: 10, messages: samples.length, missing: 0, duplicates: 0, p95_ms: Math.round(p95 * 10) / 10 }
  if (evidence) writeFileSync(join(evidence, 'latency.json'), JSON.stringify({ summary, samples }, null, 2) + '\n')
  console.log(JSON.stringify(summary))
  assert(p95 <= 1000, 'local display p95 exceeds 1,000 ms')
  assert.deepEqual(browserErrors, [])
} finally { await browser.close() }
