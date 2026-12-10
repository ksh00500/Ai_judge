import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { publicFixture } from '../bootstrap/public-fixture.js'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.AI_JUDGE_PLAYWRIGHT_PATH ?? 'playwright')
const evidence = process.env.AI_JUDGE_EVIDENCE_DIR ? resolve(process.env.AI_JUDGE_EVIDENCE_DIR) : null
if (evidence) await mkdir(evidence, { recursive: true })

const publicTitle = '학교 행사 간식은 무엇으로 할까요?'
const privateTitle = '친구끼리만 여는 시연 공방'
const firstOpinion = '내 첫 의견'
const roomList = page => page.getByRole('region', { name: '공개 대기방' })
const joinButton = (page, title) => roomList(page).getByRole('button', { name: `입장: ${title}`, exact: true })
const emptyList = page => roomList(page).getByText('지금 입장할 수 있는 공개 방이 없어요. 새 공방을 열어 보세요.')

async function createRoom(page, title, listed) {
  await page.getByLabel('공방 주제').fill(title)
  const visibility = page.getByRole('checkbox', { name: '공개 방으로 열기' })
  assert.equal(await visibility.isChecked(), false)
  if (listed) await visibility.check()
  await page.getByRole('button', { name: '방 만들기', exact: true }).click()
  await page.getByLabel(firstOpinion).waitFor()
  const caseId = new URL(page.url()).searchParams.get('case')
  assert.ok(caseId)
  return caseId
}

async function refreshList(page) {
  const [response] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/v2/rooms' &&
      response.request().method() === 'GET'),
    roomList(page).getByRole('button', { name: '새로고침', exact: true }).click()
  ])
  assert.equal(response.status(), 200)
  return (await response.json()).rooms
}

async function shot(page, name) {
  if (evidence) await page.screenshot({ path: join(evidence, name + '.png'), fullPage: true, animations: 'disabled' })
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.AI_JUDGE_BROWSER_PATH || undefined })
try {
  const fixture = await publicFixture()
  try {
    const common = { ignoreHTTPSErrors: true, locale: 'ko-KR', reducedMotion: 'reduce' }
    const host = await browser.newPage({ ...common, viewport: { width: 1440, height: 900 } })
    const guest = await browser.newPage({ ...common, viewport: { width: 320, height: 750 }, isMobile: true, hasTouch: true })
    const observer = await browser.newPage(common)
    const errors = []
    for (const page of [host, guest, observer]) page.on('pageerror', error => errors.push(error.message))

    await Promise.all([host.goto(fixture.origin), guest.goto(fixture.origin), observer.goto(fixture.origin)])
    await emptyList(guest).waitFor()
    const privateId = await createRoom(host, privateTitle, false)
    assert.ok(!(await refreshList(guest)).some(room => room.case_id === privateId))
    assert.equal(await joinButton(guest, privateTitle).count(), 0)
    await host.goto(fixture.origin)

    const caseId = await createRoom(host, publicTitle, true)
    assert.deepEqual(await refreshList(guest), [{ case_id: caseId, title: publicTitle }])
    assert.deepEqual(await refreshList(observer), [{ case_id: caseId, title: publicTitle }])
    await joinButton(observer, publicTitle).waitFor()
    const enter = joinButton(guest, publicTitle)
    await enter.waitFor()
    assert.ok(await guest.evaluate(() => document.documentElement.scrollWidth <= 321),
      'The public room list must fit a 320px viewport')
    assert.ok((await enter.boundingBox()).height >= 44, 'The entry button must have a 44px touch target')
    await shot(guest, 'public-rooms-mobile')

    const [joined] = await Promise.all([
      guest.waitForResponse(response => new URL(response.url()).pathname === `/api/v2/c/${caseId}/join-public` &&
        response.request().method() === 'POST'),
      enter.click()
    ])
    assert.ok(joined.ok(), 'Joining through the public list should succeed')
    await guest.getByLabel(firstOpinion).waitFor()
    assert.equal(new URL(guest.url()).searchParams.get('case'), caseId)
    assert.equal(new URL(guest.url()).hash, '')
    assert.equal(await guest.getByLabel(firstOpinion).isEditable(), true)
    assert.equal(await host.getByLabel(firstOpinion).isEditable(), true)

    assert.deepEqual(await refreshList(observer), [])
    await emptyList(observer).waitFor()
    assert.equal(await joinButton(observer, publicTitle).count(), 0)

    await guest.getByLabel(firstOpinion).fill('둘이 나눠 먹을 수 있는 간식이 좋아요.')
    await guest.getByRole('button', { name: '첫 의견 보내기' }).click()
    await host.getByLabel(firstOpinion).fill('나눠 주기 쉬운 간식을 준비하면 좋아요.')
    await host.getByRole('button', { name: '첫 의견 보내기' }).click()
    await Promise.all([host.getByRole('timer').waitFor(), guest.getByRole('timer').waitFor()])
    assert.deepEqual(errors, [])
    console.log('Public room browser journey passed: opt-in, private exclusion, mobile list entry, seat filled, both opening statements.')
  } finally {
    await Promise.all(browser.contexts().map(context => context.close()))
    await fixture.close()
  }
} finally {
  await browser.close()
}
