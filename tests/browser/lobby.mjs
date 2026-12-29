import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { members } from '../bootstrap/member-fixture.js'

const { chromium } = createRequire(import.meta.url)(process.env.AI_JUDGE_PLAYWRIGHT_PATH || 'playwright')
const inbox = []
const f = await members({ email: { secret: randomBytes(32).toString('hex'), send: async mail => inbox.push(mail) } })
const errors = []
let browser, p
const button = name => p.getByRole('button', { name, exact: true })
const label = name => p.getByLabel(name, { exact: true })
const info = () => p.getByRole('button', { name: /^내 정보/ })
const rooms = () => p.locator('.match-title').allTextContents()
const combo = name => p.getByRole('combobox', { name: new RegExp('^' + name) })
const option = name => p.getByRole('option', { name, exact: true })
const atWidth = width => p.setViewportSize({ width, height: 876 })
async function shot(name) {
  await p.evaluate(async () => {
    await document.fonts.ready
    await Promise.all(Array.from(document.images, image => image.decode()))
  })
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name + ' overflow')
  if (process.env.AI_JUDGE_EVIDENCE_DIR) {
    await p.screenshot({ path: join(process.env.AI_JUDGE_EVIDENCE_DIR, 'lobby-' + name + '.png'), animations: 'disabled' })
  }
}
async function select(name, choice) {
  await combo(name).click()
  const response = p.waitForResponse(r => new URL(r.url()).pathname === '/api/v2/rooms')
  await option(choice).click()
  assert.equal((await response).status(), 200)
  await p.locator('.lobby-matches:not([inert])').waitFor({ state: 'attached' })
}
async function requestCode(email) {
  const start = inbox.length
  await label('이메일').fill(email)
  await button('인증번호 받기').click()
  await p.getByText(/메일에 적힌 6자리/).waitFor()
  assert.equal(inbox.length, start + 1)
  assert.equal(inbox.at(-1).email, email)
  await label('인증번호').fill(inbox.at(-1).code)
}
async function logout() {
  await info().click()
  await button('로그아웃').click()
  await button('로그인').waitFor()
}
async function resources() {
  return p.evaluate(() => {
    const files = performance.getEntriesByType('resource').filter(r => /\.(webp|png|woff2|js|css)$/.test(r.name))
    const sum = items => items.reduce((n, r) => n + r.transferSize, 0)
    return { files: files.length, transferred: sum(files), portraits: sum(files.filter(r => r.name.endsWith('.webp'))) }
  })
}

try {
  const examples = [
    ['분식집에서 마지막 떡볶이, 누가 먹을까?', 60, 'detective'],
    ['팀 게임 중에 전화 받기, 괜찮을까?', 300, 'gamer'],
    ['영화 보기 전에 예고편은 스포일러일까?', 120, 'standard'],
    ['친구 생일 선물은 같이 고르는 게 좋을까?', 240, 'detective'],
    ['게임 한 판 더 하자던 친구가 잠들었다면?', 180, 'gamer'],
    ['약속 시간에 5분 늦어도 지각일까?', 180, 'standard']
  ]
  for (const [title, round_seconds, judge_style] of examples) {
    f.setTime(f.now() + 4000)
    const host = await f.login(randomUUID())
    const res = await host.send('/cases', { method: 'POST', body: {
      create_id: randomUUID(), title, round_seconds, judge_style, listed_publicly: true
    } })
    assert.equal(res.status, 201)
  }
  browser = await chromium.launch({ executablePath: process.env.AI_JUDGE_BROWSER_PATH, headless: true })
  p = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1400, height: 876 } })
  p.setDefaultTimeout(8000)
  p.on('pageerror', error => errors.push(error.message))
  p.on('response', r => { if (r.status() >= 400) errors.push(new URL(r.url()).pathname + ' ' + r.status()) })
  await p.goto(f.origin)
  await p.locator('.lobby-match').first().waitFor()
  await shot('home')
  const cold = await resources()
  assert.equal((await rooms()).length, 3)
  await p.getByRole('link', { name: '공개 판결', exact: true }).click()
  await p.getByRole('link', { name: 'Judgefight 홈' }).click()
  await p.locator('.lobby-match').first().waitFor()
  await shot('return')
  const warm = await resources()
  console.log({ cold, warm })
  assert.ok(cold.portraits > 0 && cold.portraits < 900000)
  assert.equal(warm.transferred, 0)
  await p.getByRole('link', { name: '공방 목록', exact: true }).click()
  await p.waitForURL(f.origin + '/rooms')
  await p.locator('.lobby-match').nth(5).waitFor()
  assert.equal(await label('공방 주제').count(), 0)
  assert.equal((await rooms())[0], examples[5][0])
  await shot('directory')
  await combo('공방 정렬').click()
  await shot('order')
  await combo('공방 정렬').press('Escape')
  await select('공방 정렬', '오래 기다린 순')
  assert.equal((await rooms())[0], examples[0][0])
  await select('공방 정렬', '긴 시간순')
  assert.equal((await rooms())[0], examples[1][0])
  await select('공방 정렬', '짧은 시간순')
  assert.equal((await rooms())[0], examples[0][0])
  await atWidth(390)
  await combo('판사 필터').click()
  await shot('mobile-menu')
  await p.locator('.rooms-mast h1').click()
  assert.equal(await combo('판사 필터').getAttribute('aria-expanded'), 'false')
  await select('판사 필터', '방구석 게이머 판사')
  await select('시간 필터', '3분')
  assert.deepEqual(await rooms(), [examples[4][0]])
  await atWidth(320)
  await shot('compact')
  await label('공방 주제 검색').fill('떡볶이')
  await button('필터 초기화').waitFor()
  await button('필터 초기화').click()
  await p.locator('.lobby-match').nth(5).waitFor()
  await label('공방 주제 검색').fill('약속')
  await p.waitForFunction(() => document.querySelectorAll('.lobby-match').length === 1)
  assert.deepEqual(await rooms(), [examples[5][0]])
  await button('검색어 지우기').click()
  await p.locator('.lobby-match').nth(5).waitFor()
  await atWidth(390)
  await p.getByRole('link', { name: '새 공방 열기' }).first().click()
  await label('공방 주제').fill('점심은 비빔밥 어때?')
  await combo('공방 시간').press('Enter')
  await combo('공방 시간').press('End')
  await combo('공방 시간').press('Enter')
  assert.match(await combo('공방 시간').innerText(), /5분/)
  f.identity('link-test')
  await button('방 만들기').click()
  await shot('login')
  await button('Google로 계속하기').click()
  await info().waitFor()
  await p.waitForFunction(() => document.querySelector('.lobby-entry input')?.value === '점심은 비빔밥 어때?')
  assert.match(await combo('공방 시간').innerText(), /5분/)
  const account = async () => (await (await p.request.get(f.origin + '/api/v2/account')).json()).account
  const original = await account()
  const password = randomBytes(16).toString('hex')
  const address = 'demo@example.org'
  await info().click()
  await button('이메일 로그인 연결').click()
  await requestCode(address)
  await label('비밀번호').fill(password)
  await button('이메일 연결하기').click()
  await p.getByText('이메일 로그인 연결됨').waitFor()
  await button('로그아웃').click()
  await button('로그인').click()
  await label('이메일').fill(address)
  await label('비밀번호').fill(password)
  await button('이메일로 로그인').click()
  await info().waitFor()
  assert.equal((await account()).id, original.id)
  await logout()
  const other = 'newcomer@example.org'
  await button('로그인').click()
  await button('회원가입').click()
  await shot('signup')
  await requestCode(other)
  await label('닉네임').fill('마지막떡볶이')
  await label('비밀번호').fill(password)
  await button('가입하고 시작하기').click()
  await button('내 정보 · 마지막떡볶이').waitFor()
  assert.equal((await account()).free, 1)
  await logout()
  await button('로그인').click()
  await button('인증번호로 로그인').click()
  await requestCode(other)
  await button('인증번호로 로그인').click()
  await info().waitFor()
  await logout()
  await button('로그인').click()
  await button('비밀번호 찾기').click()
  await requestCode(other)
  const changed = randomBytes(17).toString('hex')
  await label('새 비밀번호').fill(changed)
  await button('비밀번호 변경 후 로그인').click()
  await info().waitFor()
  await logout()
  f.setTime(f.now() + 3 * 86400000)
  await button('로그인').click()
  await label('이메일').fill(other)
  await label('비밀번호').fill(changed)
  await button('이메일로 로그인').click()
  await p.getByText('무료 3/3', { exact: true }).waitFor()
  await shot('full-tickets')
  await p.getByRole('link', { name: '공방 목록', exact: true }).click()
  await p.getByText(/아직 기다리는 상대/).waitFor()
  await label('공방 주제 검색').fill('없음')
  await button('필터 초기화').waitFor()
  assert.deepEqual(errors, [])
  console.log('PASS home, cached return, room search, sorting, filters, draft, link, signup, email code, recovery and three tickets')
} catch (error) {
  console.log(errors)
  throw error
} finally {
  await browser?.close()
  await f.close()
}
