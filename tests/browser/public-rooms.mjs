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
const defaultTitle = '기본 시간을 쓰는 공개 공방'
const firstOpinion = '내 첫 의견'
const roomList = page => page.getByRole('region', { name: '공개 대기방' })
const joinButton = (page, title) => roomList(page).getByRole('button', { name: `입장: ${title}`, exact: true })
const emptyList = page => roomList(page).getByText('지금 입장할 수 있는 공개 방이 없어요. 새 공방을 열어 보세요.')
const durationInput = page => page.getByRole('combobox', { name: '공방 시간' })
const durationNotice = (page, minutes) =>
  page.getByText(`두 사람이 첫 의견을 보내면 ${minutes}분 공방이 시작돼요.`, { exact: true })
const timer = page => page.getByRole('timer')

function responseFor(page, method, path) {
  return page.waitForResponse(response => new URL(response.url()).pathname === `/api/v2${path}` &&
    response.request().method() === method)
}

async function createRoom(page, title, listed, seconds = 180) {
  await page.getByLabel('공방 주제').fill(title)
  assert.equal(await durationInput(page).inputValue(), '180')
  if (seconds !== 180) await durationInput(page).selectOption(String(seconds))
  const visibility = page.getByRole('checkbox', { name: '공개 방으로 열기' })
  assert.equal(await visibility.isChecked(), false)
  if (listed) await visibility.check()
  const [creation] = await Promise.all([
    responseFor(page, 'POST', '/cases'),
    page.getByRole('button', { name: '방 만들기', exact: true }).click()
  ])
  assert.equal(creation.status(), 201)
  assert.equal((await creation.json()).preparation.round_seconds, seconds)
  await page.getByLabel(firstOpinion).waitFor()
  const caseId = new URL(page.url()).searchParams.get('case')
  assert.ok(caseId)
  await durationNotice(page, seconds / 60).waitFor()
  assert.equal(await durationInput(page).inputValue(), String(seconds))
  return caseId
}

async function refreshList(page) {
  const [response] = await Promise.all([
    responseFor(page, 'GET', '/rooms'),
    roomList(page).getByRole('button', { name: '새로고침', exact: true }).click()
  ])
  assert.equal(response.status(), 200)
  return (await response.json()).rooms
}

async function shot(page, name) {
  if (evidence) await page.screenshot({ path: join(evidence, name + '.png'), fullPage: true, animations: 'disabled' })
}

async function joinFromList(page, title, caseId) {
  const [joined] = await Promise.all([
    responseFor(page, 'POST', `/c/${caseId}/join-public`),
    joinButton(page, title).click()
  ])
  assert.equal(joined.status(), 200)
  await page.getByLabel(firstOpinion).waitFor()
  assert.equal(new URL(page.url()).searchParams.get('case'), caseId)
  assert.equal(new URL(page.url()).hash, '')
  return joined.json()
}

async function assertTimer(page, seconds) {
  await timer(page).waitFor()
  const displayed = (await timer(page).innerText()).trim()
  assert.match(displayed, /^\d{2}:[0-5]\d$/)
  const [minutes, remainder] = displayed.split(':').map(Number)
  const actual = minutes * 60 + remainder
  assert.ok(actual <= seconds && actual >= seconds - 3, `Expected ${seconds}s, timer displayed ${displayed}`)
}

async function beginRound(host, guest, origin, caseId, seconds) {
  const base = `/c/${caseId}`
  await guest.getByLabel(firstOpinion).fill('둘이 나눠 먹을 수 있는 간식이 좋아요.')
  const [first] = await Promise.all([
    responseFor(guest, 'PUT', base + '/readiness/me'),
    guest.getByRole('button', { name: '첫 의견 보내기' }).click()
  ])
  assert.equal(first.status(), 200)
  assert.equal((await first.json()).phase, 'preparing')
  // The guest response can precede the host's asynchronous setup redraw.
  await host.getByText('A 대기 / B 첫 의견 접수', { exact: true }).waitFor()
  assert.deepEqual(await Promise.all([timer(host).count(), timer(guest).count()]), [0, 0])
  await host.getByLabel(firstOpinion).fill('나눠 주기 쉬운 간식을 준비하면 좋아요.')
  const [second] = await Promise.all([
    responseFor(host, 'PUT', base + '/readiness/me'),
    host.getByRole('button', { name: '첫 의견 보내기' }).click()
  ])
  assert.equal(second.status(), 200)
  assert.equal((await second.json()).phase, 'live')
  await Promise.all([assertTimer(host, seconds), assertTimer(guest, seconds)])
  const rooms = await Promise.all([host, guest].map(async page => {
    const response = await page.request.get(origin + '/api/v2' + base)
    assert.equal(response.status(), 200)
    return response.json()
  }))
  assert.deepEqual(rooms.map(room => room.phase), ['live', 'live'])
  assert.equal(rooms[0].started_at, rooms[1].started_at)
  assert.equal(rooms[0].deadline_at, rooms[1].deadline_at)
  assert.equal(Date.parse(rooms[0].deadline_at) - Date.parse(rooms[0].started_at), seconds * 1000)
  return Date.parse(rooms[0].started_at)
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
    const privateId = await createRoom(host, privateTitle, false, 120)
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

    const joined = await joinFromList(guest, publicTitle, caseId)
    assert.equal(joined.preparation.round_seconds, 180)
    assert.equal(await guest.getByLabel(firstOpinion).isEditable(), true)
    assert.equal(await host.getByLabel(firstOpinion).isEditable(), true)
    await durationNotice(guest, 3).waitFor()
    assert.equal(await durationInput(guest).count(), 0)

    assert.deepEqual(await refreshList(observer), [])
    await emptyList(observer).waitFor()
    assert.equal(await joinButton(observer, publicTitle).count(), 0)

    await host.setViewportSize({ width: 320, height: 750 })
    assert.ok(await host.evaluate(() => document.documentElement.scrollWidth <= 321),
      'The host settings must fit a 320px viewport')
    assert.ok((await durationInput(host).boundingBox()).height >= 44,
      'The duration menu must have a 44px touch target')
    await durationInput(host).selectOption('240')
    const [saved] = await Promise.all([
      responseFor(host, 'PATCH', `/c/${caseId}/preparation`),
      host.getByRole('button', { name: '준비 내용 저장', exact: true }).click()
    ])
    assert.equal(saved.status(), 200)
    assert.equal((await saved.json()).preparation.round_seconds, 240)
    await Promise.all([durationNotice(host, 4).waitFor(), durationNotice(guest, 4).waitFor()])
    await shot(host, 'public-round-duration-host-mobile')
    await guest.getByText('4분', { exact: true }).waitFor()
    assert.equal(await durationInput(guest).count(), 0)
    await shot(guest, 'public-round-duration-guest')
    const starts = await beginRound(host, guest, fixture.origin, caseId, 240)
    await shot(guest, 'public-round-duration-timer')
    fixture.setTime(starts + 61_000)
    await guest.reload()
    await assertTimer(guest, 179)

    await host.setViewportSize({ width: 1440, height: 900 })
    await Promise.all([host.goto(fixture.origin), guest.goto(fixture.origin)])
    const defaultId = await createRoom(host, defaultTitle, true)
    assert.deepEqual(await refreshList(guest), [{ case_id: defaultId, title: defaultTitle }])
    assert.equal((await joinFromList(guest, defaultTitle, defaultId)).preparation.round_seconds, 180)
    await beginRound(host, guest, fixture.origin, defaultId, 180)
    assert.deepEqual(errors, [])
    console.log('Public room browser journey passed: private exclusion, mobile entry, default 3-minute round, host-only 4-minute setting and shared reconnect timer.')
  } finally {
    await Promise.all(browser.contexts().map(context => context.close()))
    await fixture.close()
  }
} finally {
  await browser.close()
}
