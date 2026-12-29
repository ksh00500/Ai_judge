// Uses the real local HTTPS app, isolated database and audio graph. Only sign-in and evaluation are synthetic.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { members } from '../bootstrap/member-fixture.js'
import { friendlyFixture } from '../../src/server/fixtures/friendly.js'

const { chromium } = createRequire(import.meta.url)(process.env.AI_JUDGE_PLAYWRIGHT_PATH ?? 'playwright')
const folder = process.env.AI_JUDGE_EVIDENCE_DIR
const subject = '마지막 피자 한 조각, 누가 먹을까?'
const errors = []
const button = (p, name) => p.getByRole('button', { name, exact: true })
const toggle = (p, name) => p.getByRole('switch', { name, exact: true })
const shot = async (p, name) => {
  await p.evaluate(() => document.fonts.ready)
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + ' overflow')
  if (folder) await p.screenshot({ path:join(folder,'experience-'+name+'.png'), fullPage:!await p.locator('dialog[open]').count() })
}

const f = await members({ provider: () => (snapshot, { mode }) => {
  const result = friendlyFixture(snapshot)
  if (mode === 'provisional') {
    const last = snapshot.evidence.filter(r => r.kind === 'message').at(-1)
    for (const key of ['a','b']) {
      result.scores[key] = result.scores[key].map(row => last.submitted_by === key.toUpperCase()
        ? { ...row, value:4, ref_ids:[last.ref_id] } : { ...row, value:1 })
    }
  }
  return result
} })
const browser = await chromium.launch({headless:true,executablePath:process.env.AI_JUDGE_BROWSER_PATH})
function monitor() {
  window.starts = []
  window.activeSounds = new Map()
  window.maxAmplitude = 0
  const sources = new WeakMap()
  const bytes = Response.prototype.arrayBuffer
  Response.prototype.arrayBuffer = async function () {
    const body = await bytes.call(this)
    sources.set(body, new URL(this.url).pathname.split('/').pop())
    return body
  }
  const decode = BaseAudioContext.prototype.decodeAudioData
  BaseAudioContext.prototype.decodeAudioData = async function (input) {
    const data = await decode.call(this,input)
    sources.set(data, sources.get(input))
    return data
  }
  const begin = AudioBufferSourceNode.prototype.start
  AudioBufferSourceNode.prototype.start = function (...args) {
    const name = sources.get(this.buffer)
    begin.apply(this,args)
    window.activeSounds.set(this,name)
    window.starts.push(name)
    this.addEventListener('ended', () => window.activeSounds.delete(this))
  }
  const compression = BaseAudioContext.prototype.createDynamicsCompressor
  BaseAudioContext.prototype.createDynamicsCompressor = function () {
    const output = compression.call(this)
    const meter = this.createAnalyser()
    output.connect(meter)
    const values = new Float32Array(2048)
    setInterval(() => {
      meter.getFloatTimeDomainData(values)
      window.maxAmplitude = Math.max(window.maxAmplitude, Math.max(...values))
    },30)
    return output
  }
}
async function open(identity, width) {
  const page = await browser.newPage({ ignoreHTTPSErrors:true, viewport:{width,height:900}, locale:'ko-KR',
    reducedMotion:width < 600 ? 'reduce' : 'no-preference', isMobile:width<600,hasTouch:width<600 })
  page.setDefaultTimeout(9000)
  const seat = await f.login(identity)
  const [name,value] = seat.cookie().split('=')
  await page.context().addCookies([{name,value,url:f.origin,httpOnly:true,secure:true}])
  page.on('pageerror', e => errors.push(e.message))
  page.on('response', r => { if (r.status() >= 400) errors.push([new URL(r.url()).pathname,r.status()]) })
  await page.addInitScript(monitor)
  await page.goto(f.origin)
  await page.getByLabel('공방 주제').waitFor()
  assert.equal(await page.evaluate(()=>performance.getEntriesByType('resource').some(e=>e.name.includes('/assets/sound/'))),false)
  return page
}
const sound = async (p, name) => p.waitForFunction(n => window.starts.includes(n),name)
const events = p => p.evaluate(()=>window.starts)
async function send(p, text, number) {
  await p.getByLabel('내 주장').fill(text)
  await button(p,'문장 보내기').click()
  await p.locator('.message-row[data-seq="'+number+'"]').waitFor()
}
try {
  const a=await open('demo-a',1440)
  const b=await open('demo-b',390)
  for (const p of [a,b]) {
    await button(p,'소리 설정').click()
    for (const label of ['배경음악','효과음']) assert.equal(await toggle(p,label).getAttribute('aria-checked'),'false')
    await toggle(p,'효과음').click()
    await sound(p,'join.wav')
    await p.waitForFunction(() => window.maxAmplitude > .0005)
    assert.ok(!(await events(p)).includes('lobby.mp3'))
    await toggle(p,'배경음악').click()
    await sound(p,'lobby.mp3')
    await p.getByLabel('배경음악 음량').press('ArrowLeft')
    await shot(p,p===a?'sound':'sound-mobile')
    await toggle(p,'효과음').click()
    await p.waitForFunction(()=>[...activeSounds.values()].join(',')==='lobby.mp3')
    await toggle(p,'배경음악').click()
    await p.waitForFunction(()=>!activeSounds.size)
    await toggle(p,'배경음악').click()
    await toggle(p,'효과음').click()
    await button(p,'닫기').click()
    await p.reload()
    await button(p,'소리 설정').click()
    assert.equal(await toggle(p,'효과음').getAttribute('aria-checked'),'true')
    assert.equal(await toggle(p,'배경음악').getAttribute('aria-checked'),'true')
    assert.equal(await p.getByLabel('배경음악 음량').inputValue(),'37')
    await button(p,'닫기').click()
    await sound(p,'lobby.mp3')
  }
  console.log('PASS initial silence, two independent switches, real audio signal, volume persistence')
  await a.getByLabel('공방 주제').fill(subject)
  await a.getByRole('checkbox',{name:'공개 방으로 열기'}).check()
  await button(a,'방 만들기').click()
  await a.getByLabel('내 첫 의견').waitFor()
  await b.getByRole('link',{name:'공방 목록',exact:true}).click()
  await button(b,'입장: '+subject).click()
  await b.getByLabel('내 첫 의견').waitFor()
  await sound(a,'join.wav')
  const draft = b.getByLabel('내 첫 의견')
  await draft.fill('우리 반씩 나눠 먹는 게 어때?')
  await draft.evaluate(node => node.setSelectionRange(2, 5))
  await a.getByLabel('내 첫 의견').fill('아까 내가 한 조각을 먼저 양보했잖아.')
  await button(a,'첫 의견 보내기').click()
  await b.getByText('A 첫 의견 접수 / B 대기',{exact:true}).waitFor()
  assert.deepEqual(await draft.evaluate(node => [document.activeElement === node,
    node.value, node.selectionStart, node.selectionEnd]), [true,'우리 반씩 나눠 먹는 게 어때?',2,5])
  console.log('PASS peer readiness preserves the other editor, text, and selection')
  await button(b,'첫 의견 보내기').click()
  for (const p of [a,b]) {
    await p.getByRole('timer').waitFor()
    await sound(p,'ready.wav')
    await sound(p,'arena.mp3')
    assert.equal((await events(p)).filter(n=>/mine-|theirs-/.test(n)).length,0)
  }
  const row=(await f.db.query('SELECT started_at,deadline_at FROM debate_case')).rows[0]
  const start=row.started_at.getTime(), end=row.deadline_at.getTime()
  assert.equal(end-start,180000)
  await send(a,'처음에 두 조각씩 먹기로 했는데 너는 벌써 세 조각 먹었어.',3)
  await sound(a,'mine-a.wav')
  await sound(b,'theirs-a.wav')
  f.setTime(start+18000)
  await f.worker.tick({wait:true})
  for (const p of [a,b]) await sound(p,'highlight.wav')
  await a.waitForFunction(()=>document.querySelector('.hero').src.includes('-focus.webp'))
  await shot(a,'focus')
  assert.equal(await b.locator('.impact-cue').count(),0)
  await send(b,'다시 보니 두 조각 중 한 조각은 네 접시에 올려 놨어.',4)
  await sound(a,'theirs-a.wav')
  await sound(b,'mine-a.wav')
  f.setTime(start+66000)
  await f.worker.tick({wait:true})
  await a.locator('[data-swing="B"]').first().waitFor()
  await shot(a,'reversal')
  for (const p of [a,b]) await sound(p,'pivot.wav')
  assert.equal(await b.locator('[data-swing]').count(),0)
  await a.locator('[data-swing]').first().waitFor({state:'detached'})
  await b.reload()
  await b.getByLabel('내 주장').click()
  await sound(b,'arena.mp3')
  assert.equal((await events(b)).filter(n=>n.endsWith('.wav')).length,0)
  console.log('PASS two participants, paper cues, two-sided AI emphasis, lead reversal, reduced motion and reload')
  f.setTime(end-14400)
  await sound(a,'tension.mp3')
  f.setTime(end-2900)
  await sound(a,'tick.wav')
  f.setTime(end)
  await f.worker.tick({wait:true})
  await a.getByRole('heading',{name:'AI 검토 중'}).waitFor()
  await sound(a,'close.wav')
  await shot(a,'review')
  await shot(b,'review-mobile')
  f.setTime(end+15000)
  for (const p of [a,b]) {
    await p.getByRole('heading',{name:'판결 이유'}).waitFor()
    await sound(p,'gavel.wav')
    await sound(p,'final.mp3')
    await sound(p,'stamp.wav')
    await p.locator('.cameo-art').evaluate(el=>el.decode())
    assert.equal(await p.locator('.verdict-seal svg').count(),1)
    assert.equal(await p.locator('.seal-press').count(),p===a?1:0)
    await p.waitForTimeout(1250)
    await shot(p,p===a?'verdict':'verdict-mobile')
    await button(p,'결과 카드 만들기').click()
    const save=button(p,'PNG 저장')
    const canvas=p.locator('dialog[open] canvas')
    await canvas.waitFor()
    for (const [name,h] of [['square',1080],['story',1920]]) {
      if (name==='story') await p.getByText('스토리 9:16',{exact:true}).click()
      const [download] = await Promise.all([p.waitForEvent('download'),save.click()])
      const binary = await (await download.createReadStream()).toArray()
      const bytes = Buffer.concat(binary)
      assert.equal(bytes.readUInt32BE(16),1080)
      assert.equal(bytes.readUInt32BE(20),h)
      assert.doesNotMatch(await canvas.getAttribute('aria-label'),/피자|demo-|양보|case=/)
      if (folder && p===a) await download.saveAs(join(folder,'experience-'+name+'.png'))
      await shot(p,'editor-'+name+(p===a?'':'-mobile'))
    }
    await button(p,'닫기').click()
    await p.reload()
    await p.getByRole('heading',{name:'판결 이유'}).waitFor()
    await button(p,'소리 설정').click()
    assert.deepEqual(await events(p),[])
  }
  assert.deepEqual(errors,[])
  console.log('PASS countdown, review, verdict sounds and seals, privacy, 1080 PNG x2 per seat, silent revisit')
} catch (failure) {
  for (const [i,c] of browser.contexts().entries()) for (const p of c.pages()) {
    console.log(i,await events(p).catch(()=>[]))
    if (folder) await p.screenshot({path:join(folder,'experience-failure-'+i+'.png')}).catch(()=>{})
  }
  console.log(errors)
  throw failure
} finally { await browser.close(); await f.close() }
