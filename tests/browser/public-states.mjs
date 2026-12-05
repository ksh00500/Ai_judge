import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { publicFixture } from '../bootstrap/public-fixture.js'
import { friendlyFixture } from '../../src/server/fixtures/friendly.js'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.AI_JUDGE_PLAYWRIGHT_PATH ?? 'playwright')
const browser = await chromium.launch({ executablePath: process.env.AI_JUDGE_BROWSER_PATH || undefined })
let completeWaiting
const waiting = new Promise(resolve => { completeWaiting = resolve })
let waitingSnapshot
const fixture = await publicFixture({ provider: () => snapshot => {
  if (snapshot.title === '검토 대기') { waitingSnapshot = snapshot; return waiting }
  if (snapshot.title === '비용 한도') throw Object.assign(new Error('fixture limit'), { reason:'budget_limited' })
  if (snapshot.title === '공급자 설정 오류') throw Object.assign(new Error('fixture provider'), { reason:'configuration' })
  if (snapshot.title === '자료 부족') return friendlyFixture({ ...snapshot, evidence: [] })
  return friendlyFixture(snapshot)
} })
const session = await browser.newContext({ ignoreHTTPSErrors:true, reducedMotion:'reduce' })
try {
  const page = await session.newPage()
  for (const [topic,expected,hasRatio] of [
    ['비용 한도','판결문 · 기본 비율',true],
    ['공급자 설정 오류','판결문 · 기본 비율',true],
    ['자료 부족','판결 이유',true],
    ['검토 대기','판결을 기다리고 있어요',false]
  ]) {
    const room=await fixture.room(topic)
    const starts=await room.ready()
    await room.send(room.a,'아직 한 쪽 자료만 있어요.')
    fixture.setTime(starts+60_000)
    await fixture.worker.tick({wait:topic!=='검토 대기'})
    fixture.setTime(starts+75_000)
    await session.clearCookies()
    const cookie=room.a.cookie()
    await session.addCookies([{name:cookie.slice(0,cookie.indexOf('=')),value:cookie.slice(cookie.indexOf('=')+1),
      url:fixture.origin,httpOnly:true,secure:true,sameSite:'Lax'}])
    await page.goto(fixture.origin+'/?case='+room.caseId)
    await page.getByText(expected,{exact:true}).waitFor({timeout:6000})
    assert.equal(await page.locator('.score').count(),Number(hasRatio))
    if (hasRatio) assert.match(await page.locator('.score').getAttribute('aria-label'),/A 50 대 B 50/)
    console.log('TC-050:', expected)
  }
} finally {
  completeWaiting(waitingSnapshot ? friendlyFixture(waitingSnapshot) : null)
  await browser.close()
  await fixture.close()
}
