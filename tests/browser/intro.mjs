import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { localCertificate } from '../../scripts/local/dev.js'
import { createPublicApplication } from '../../src/server/public-app.js'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.AI_JUDGE_PLAYWRIGHT_PATH ?? 'playwright')
const browser = await chromium.launch({
  executablePath: process.env.AI_JUDGE_BROWSER_PATH || undefined,
  headless: true
})
const shots = process.env.AI_JUDGE_INTRO_SHOTS
const app = await createPublicApplication({ membership: null })
try {
  if (shots) await mkdir(shots, { recursive: true })
  const origin = await app.listen(localCertificate())
  for (const [width, height] of [[1366, 900], [390, 844], [320, 640]]) {
    const mobile = width < 800
    const page = await browser.newPage({
      viewport: { width, height }, ignoreHTTPSErrors: true, isMobile: mobile, hasTouch: mobile,
      reducedMotion: mobile ? 'reduce' : 'no-preference'
    })
    const errors = []
    const requests = []
    const shot = async name => {
      if (shots) await page.screenshot({ path: join(shots, width + '-' + name + '.jpg'), quality: 92 })
    }
    page.setDefaultTimeout(7000)
    page.on('pageerror', error => errors.push(error.message))
    page.on('response', response => {
      if (response.status() >= 400) errors.push(response.status() + ' ' + response.url())
    })
    page.on('request', request => requests.push(request.url()))
    await page.goto(origin + '/intro')
    assert.equal(page.url(), origin + '/intro/')
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    assert.equal(requests.some(url => url.endsWith('.mp4')), false)
    assert.equal(await page.locator('a[href="https://judgefight.keyda.site/"]').count(), 4)
    await shot('hero')
    await page.click('.movie')
    await page.waitForFunction(() => document.querySelector('video').currentTime > 0)
    await page.evaluate(() => { document.querySelector('video').currentTime = 24 })
    await page.waitForFunction(() => {
      const v = document.querySelector('video')
      return v.readyState >= 2 && v.currentTime > 25 && v.duration >= 31 && v.duration < 33
    })
    await shot('film')
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => !document.querySelector('video').hasAttribute('src'))
    assert.equal(await page.evaluate(() => document.activeElement.matches('.movie')), true)
    if (mobile) {
      await page.tap('#menu')
      assert.equal(await page.locator('#menu').getAttribute('aria-expanded'), 'true')
      await page.tap('#nav a[href="#cases"]')
      assert.equal(await page.locator('#menu').getAttribute('aria-expanded'), 'false')
    }
    for (const [n, ratio] of [42, 90, 42, 50].entries()) {
      await page.click('[data-case="' + n + '"]')
      await page.waitForSelector('#conversation')
      assert.equal(await page.locator('.chat').count(), n === 2 ? 4 : 2)
      await shot('round-' + n)
      await page.click('[data-choice="' + ['B', 'A', 'A', 'tie'][n] + '"]')
      assert.equal(await page.textContent('.score-a'), String(ratio))
      assert.equal(await page.textContent('.score-b'), String(100 - ratio))
      assert.equal(await page.isVisible('#decisive'), n !== 3)
      assert.equal(await page.evaluate(() => {
        const match = document.querySelector('#match')
        return match.scrollWidth <= match.clientWidth
      }), true)
      await shot('score-' + n)
      await page.click('#again')
      await page.click('[data-choice="tie"]')
      await page.click('#next')
      assert.equal(await page.textContent('#case-no'), 'CASE 0' + ((n + 1) % 4 + 1))
      await page.click('#match .x')
    }
    for (const n of [1, 2, 0]) {
      await page.click('[data-step="' + n + '"]')
      const image = page.locator('#demo img:visible')
      assert.equal(await image.getAttribute('src'), 'media/step-' + (n + 1) + '.webp')
      await image.evaluate(el => el.decode())
      const judge = page.locator('[data-judge="' + n + '"]')
      await judge.click()
      assert.equal(await page.textContent('.speaker'), (await judge.textContent()).trim())
      assert.equal(await judge.getAttribute('aria-pressed'), 'true')
    }
    await page.click('details:first-child summary')
    assert.equal(await page.isVisible('details:first-child p'), true)
    assert.ok(requests.every(url => url.startsWith(origin + '/intro') && !url.includes('/api/')))
    assert.deepEqual(errors, [])
    await page.close()
    console.log('PASS intro ' + width + 'px — trailer, 4 cases, replay, next, steps, judges, FAQ, same-origin content only')
  }
} finally {
  await app.close()
  await browser.close()
}
