import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { publicFixture } from '../bootstrap/public-fixture.js'
import { friendlyFixture } from '../../src/server/fixtures/friendly.js'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.AI_JUDGE_PLAYWRIGHT_PATH ?? 'playwright')
const browser = await chromium.launch({ headless: true, executablePath: process.env.AI_JUDGE_BROWSER_PATH || undefined,
  args: ['--disable-background-timer-throttling'] })
const evidence = process.env.AI_JUDGE_EVIDENCE_DIR ? resolve(process.env.AI_JUDGE_EVIDENCE_DIR) : null
if (evidence) await mkdir(evidence, { recursive: true })
const errors = []
function watch(page) { page.on('pageerror', error => errors.push(error.message)); return page }
async function shot(page,name) { if (evidence) await page.screenshot({ path: join(evidence,name+'.png'), fullPage:true, animations:'disabled' }) }
async function context(options = {}) {
  return browser.newContext({ ignoreHTTPSErrors:true, locale:'ko-KR', ...options })
}
async function ensureLayout(page,width) {
  await page.setViewportSize({width,height:900})
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'horizontal overflow at ' + width)
}

// Exercise the presentation threshold without changing the scoring fixture or sending model requests.
async function decisiveExamples(page, origin) {
  await page.goto(origin)
  await page.getByRole('button',{name:'피자 마지막 조각'}).waitFor()
  await page.evaluate(async () => {
    const {showPublicVerdict} = await import('/verdict/public-verdict.js')
    const root = document.createElement('main')
    root.className = 'layout'
    document.body.replaceChildren(root)
    const room = {title:'마지막 한 조각은 누구에게?', case_id:'example'}
    const text = '처음 양보한 사람이 두 조각을 먼저 먹었다면요? ' + '같은 양으로 나눠 먹기로 했잖아요. '.repeat(12) + '<em>원문</em>'
    const decisive = {side:'B', ref_id:'m-2', criterion:'rebuttal', reason:'처음 두 조각을 먹은 사실로 양보했다는 주장을 반박했어요.'}
    const citation = {kind:'message', ref_id:'m-2', seq:2, submitted_by:'B', text}
    window.exampleVerdict = async (changes, ref, rows=[], animate=true) => {
      const verdict = {ratio:{a:30,b:70}, presentation:{judge_style:'standard', verdict_text:'나눈 총량이 중요해요.'},
        issues:[], decisive, ...changes}
      showPublicVerdict(root, room, verdict, {animate, records:()=>rows, source:async()=>{
        if (ref === null) throw new Error('missing citation')
        return {...citation,...ref}
      }})
      await Promise.resolve()
      return Boolean(root.querySelector('.decisive-card'))
    }
  })
  assert.ok(await page.evaluate(()=>window.exampleVerdict()))
  await page.locator('.score .tag-b .winner-stamp').waitFor()
  assert.equal(await page.locator('.decisive-quote em').count(),0)
  const open=page.getByRole('button',{name:'원문 보기',exact:true})
  await open.click()
  assert.match(await page.getByRole('dialog').textContent(),/<em>원문<\/em>/)
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({state:'detached'})
  assert.ok(await open.evaluate(node=>document.activeElement===node))
  await shot(page,'verdict-strong-example')
  await ensureLayout(page,320)
  await shot(page,'verdict-strong-mobile-example')
  assert.ok(await page.evaluate(()=>window.exampleVerdict({}, {}, [], false)))
  assert.equal(await page.locator('.result-enter,.decisive-enter,.impact-cue').count(),0)
  for (const changes of [{fallback:true},{outcome:'held'},{ratio:{a:50,b:50}},{ratio:{a:55,b:45}},{decisive:null}]) {
    assert.equal(await page.evaluate(v=>window.exampleVerdict(v),changes),false)
  }
  for (const ref of [null,{kind:'other'},{ref_id:'m-3'},{seq:1},{submitted_by:'A'},{text:' '}]) {
    assert.equal(await page.evaluate(v=>window.exampleVerdict({},v),ref),false)
  }
  assert.equal(await page.evaluate(()=>window.exampleVerdict({}, {}, [{seq:2,author_side:'A',text:'오류'}])),false)
  assert.equal(await page.evaluate(()=>window.exampleVerdict({}, {}, [
    {seq:2,author_side:'B',text:'중복'}, {seq:2,author_side:'B',text:'다른 내용'}
  ])),false)
  assert.deepEqual(await page.locator('.score strong').allTextContents(),['30','70'])
}

async function flow() {
  const f = await publicFixture({ provider: () => (snapshot, { mode }) => {
    const result = friendlyFixture(snapshot)
    const cited = snapshot.evidence.find(item => item.seq === 3 && item.submitted_by === 'A')
    if (mode === 'provisional' && cited) {
      result.scores.a[0] = { ...result.scores.a[0], value: 4, ref_ids: [cited.ref_id] }
      result.evidence_gaps = ['가상 실험 자료의 적용 범위는 지금 주제까지예요.']
    }
    return result
  } })
  const desktop = await context({ viewport:{width:1440,height:900}, reducedMotion:'reduce' })
  const portable = await context({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true, reducedMotion:'reduce' })
  const outsider = await context()
  const receiptHolder = await context()
  try {
    const a = watch(await desktop.newPage())
    const b = watch(await portable.newPage())
    const visitor = watch(await outsider.newPage())
    await a.goto(f.origin)
    await a.getByRole('button',{name:'피자 마지막 조각'}).click()
    await a.getByRole('combobox',{name:'공방 시간'}).selectOption('60')
    await a.getByRole('button',{name:'방 만들기'}).click()
    await a.getByRole('button',{name:'친구 초대 링크 만들기'}).click()
    const invitation = await a.getByLabel('친구에게 보낼 주소').inputValue()
    const caseId = new URL(invitation).searchParams.get('case')
    await b.goto(invitation)
    await b.getByLabel('내 첫 의견').fill('두 사람이 한 조각을 나누면 좋아요.')
    await b.getByRole('button',{name:'첫 의견 보내기'}).click()
    assert.equal(await a.getByRole('timer').count(),0)
    await a.getByLabel('내 첫 의견').fill('아까 한 조각 먼저 양보했어요.')
    await a.getByRole('button',{name:'첫 의견 보내기'}).click()
    let releaseFirst, reachedFirst
    const firstWaiting = new Promise(resolve => { reachedFirst = resolve })
    const allowFirst = new Promise(resolve => { releaseFirst = resolve })
    await a.route('**/api/v2/c/*/messages', async route => {
      if (route.request().method() === 'POST') {
        reachedFirst()
        await allowFirst
      }
      await route.continue()
    })
    await a.getByLabel('내 주장').fill('아까 한 조각 먼저 양보했어요.')
    await a.getByRole('button',{name:'문장 보내기'}).click()
    await firstWaiting
    assert.equal(await a.getByLabel('내 주장').inputValue(),'')
    assert.ok(await a.getByRole('button',{name:'문장 보내기'}).isEnabled())
    await a.getByLabel('내 주장').fill('응답을 기다리는 동안 다음 문장을 입력해요.')
    releaseFirst()
    await a.locator('.message-row[data-seq="3"]').waitFor()
    assert.equal(await a.getByLabel('내 주장').inputValue(),'응답을 기다리는 동안 다음 문장을 입력해요.')
    await b.getByLabel('내 주장').fill('남은 한 조각은 반씩 나눠요.')
    await b.getByRole('button',{name:'문장 보내기'}).click()
    await a.locator('.message-row[data-seq="4"]').waitFor()
    await b.locator('.message-row[data-seq="3"]').waitFor()
    assert.equal(await a.locator('.tray-a .front').getAttribute('data-seq'),'3')
    assert.equal(await b.locator('.tray-b .front').getAttribute('data-seq'),'4')
    await ensureLayout(a,1440)
    await ensureLayout(a,768)
    await ensureLayout(a,1440)
    await ensureLayout(b,320)
    await ensureLayout(b,390)
    await shot(a,'arena-desktop')
    await shot(b,'arena-mobile')
    await a.emulateMedia({ reducedMotion:'no-preference' })
    await a.getByLabel('내 주장').focus()
    const roomRow=(await f.db.query('SELECT started_at,deadline_at FROM debate_case WHERE id=$1',[caseId])).rows[0]
    const burst = a.locator('.impact-cue[data-kind=highlight][data-side=A]')
    const burstVisible = burst.waitFor({timeout:6000})
    f.setTime(roomRow.started_at.getTime()+6000)
    await Promise.all([f.worker.tick({wait:true}), burstVisible])
    assert.equal(await a.locator('.tray-a .tray-flare').count(),1)
    assert.equal(await a.locator('.tray-b .tray-flare').count(),0)
    assert.ok(await a.getByLabel('내 주장').evaluate(node => document.activeElement === node))
    assert.equal(await a.getByLabel('내 주장').inputValue(),'응답을 기다리는 동안 다음 문장을 입력해요.')
    await b.locator('.message-row[data-seq="3"] .is-highlighted').waitFor()
    assert.equal(await b.locator('.tray-flare,.impact-cue[data-kind=highlight]').count(),0)
    assert.equal(await a.locator('.message-ticket.is-highlighted').count(),1)
    assert.equal(await a.locator('.tray-a .front.is-highlighted').getAttribute('data-seq'),'3')
    if (evidence) {
      await a.screenshot({path:join(evidence,'arena-highlight-desktop.png'),fullPage:true})
      await shot(b,'arena-highlight-reduced-motion')
    }
    await burst.waitFor({state:'detached'})
    await b.reload()
    await b.locator('.message-row[data-seq="4"]').waitFor()
    assert.equal(await b.locator('.message-row').count(),4)
    assert.equal(await b.locator('.message-ticket.is-highlighted').count(),1)
    await a.reload()
    await a.locator('.message-row[data-seq="3"] .is-highlighted').waitFor()
    assert.equal(await burst.count(),0)
    const deadline=roomRow.deadline_at.getTime()
    f.setTime(deadline)
    await f.worker.tick({wait:true})
    await a.getByRole('heading',{name:'AI 검토 중'}).waitFor()
    await shot(a,'review-desktop')
    f.setTime(deadline+15000)
    await a.getByRole('heading',{name:'판결 이유'}).waitFor()
    for (const p of [a,b]) {
      await p.getByRole('heading',{name:'승부를 가른 한마디'}).waitFor()
      assert.equal(await p.locator('.decisive-card.tag-a .decisive-quote').textContent(),'아까 한 조각 먼저 양보했어요.')
      assert.equal(await p.locator('.decisive-ticket span').textContent(),'접수 1번')
      assert.deepEqual(await p.locator('.score strong').allTextContents(),['68','32'])
      assert.equal(await p.locator('.winner-stamp').count(),0)
    }
    assert.equal(await b.locator('.decisive-enter,.result-enter,.impact-cue').count(),0)
    await ensureLayout(b,320)
    await ensureLayout(b,390)
    await shot(b,'verdict-mobile')
    await a.reload()
    await a.locator('.decisive-card').waitFor()
    assert.equal(await a.locator('.decisive-enter,.result-enter,.impact-cue').count(),0)
    const citation=a.getByRole('button',{name:'근거 m-1 보기'})
    await citation.click()
    await a.getByRole('dialog').getByText('아까 한 조각 먼저 양보했어요.').waitFor()
    await a.keyboard.press('Escape')
    await a.getByRole('dialog').waitFor({state:'detached'})
    assert.ok(await citation.evaluate(node=>document.activeElement===node))
    await shot(a,'verdict-desktop')
    await a.getByRole('link',{name:'공개 미리보기'}).click()
    await a.getByLabel('공개 요약').fill('남은 조각을 두고 서로의 이유를 비교했어요.')
    await a.getByRole('button',{name:'공개본 저장'}).click()
    await a.getByRole('button',{name:'이 공개본에 동의'}).click()
    const publication=f.origin+'/?case='+caseId+'&publication=1'
    await b.goto(publication)
    await b.getByRole('button',{name:'이 공개본에 동의'}).click()
    const address=await b.getByRole('link',{name:'공개 판결 열기'}).getAttribute('href')
    await a.getByText('장기 철회 코드',{exact:true}).click()
    await a.getByRole('button',{name:'장기 철회 코드 발급'}).click()
    const savedCode = await a.getByLabel('보관할 장기 철회 코드').inputValue()
    assert.match(savedCode, /^[A-Za-z0-9_-]{43}$/)
    await a.getByLabel('저장한 코드 다시 입력').fill(savedCode)
    await a.getByRole('button',{name:'코드 저장 확인'}).click()
    await a.getByText('장기 철회 코드가 활성화됐어요.').waitFor()
    const holder = watch(await receiptHolder.newPage())
    await holder.goto(publication)
    await holder.getByText('관리 복구 코드가 있어요').click()
    await holder.getByLabel('관리 복구 코드 또는 장기 철회 코드').fill(savedCode)
    await holder.getByRole('button',{name:'관리 복구',exact:true}).click()
    await holder.getByText('공개 철회',{exact:true}).waitFor()
    assert.equal(await holder.getByText('공개본 수정',{exact:true}).count(), 0)
    await visitor.goto(f.origin+address)
    await visitor.getByText('남은 조각을 두고 서로의 이유를 비교했어요.').waitFor()
    assert.equal(await visitor.locator('.decisive-card').count(),0)
    await shot(visitor,'published-desktop')
    await visitor.getByText('이 공개 판결 신고하기').click()
    await visitor.getByRole('button',{name:'신고 접수'}).click()
    await visitor.getByText('신고를 접수했어요.').waitFor()
    const op=watch(await outsider.newPage())
    await op.goto(f.origin+'/moderation')
    await op.getByLabel('운영 검수 키').fill('isolated-preview-operator')
    await op.getByRole('button',{name:'신고 목록 열기'}).click()
    await op.getByLabel('처리 이유').fill('합성 사례 신고 확인')
    await op.getByRole('button',{name:'신고 종결'}).click()
    await op.getByText('신고 처리를 기록했어요.').waitFor()
    await b.getByText('공개 철회',{exact:true}).click()
    await b.getByRole('button',{name:'공개본 내리기'}).click()
    await b.getByText('공개를 종료했어요.').waitFor()
    await visitor.reload()
    await visitor.getByRole('heading',{name:'공개가 종료된 판결이에요'}).waitFor()
    await decisiveExamples(watch(await outsider.newPage()), f.origin)
    console.log('TC-044, TC-050, TC-056–063: verified v2 browser journey, layouts, citation focus, reports and saved withdrawal code')
  } finally {
    await Promise.all([desktop.close(),portable.close(),outsider.close(),receiptHolder.close()])
    await f.close()
  }
}
async function baselineLatency() {
  const commits = new Map()
  const f = await publicFixture({liveClock:true, logger: row => {
    if (row.event === 'message_committed') commits.set(row.case_id+':'+row.seq,row.observed_at)
  }})
  const sides = [await context(),await context()]
  const samples = []
  try {
    for (const c of sides) await c.addInitScript(() => {
      window.receiptAppearance = {}
      const observe = () => {
        const record = () => {
          for (const card of document.querySelectorAll('.message-row[data-seq]')) {
            window.receiptAppearance[card.dataset.seq] ??= Date.now()
          }
        }
        new MutationObserver(record).observe(document.body,{childList:true,subtree:true})
        record()
      }
      if (document.body) observe()
      else document.addEventListener('DOMContentLoaded',observe,{once:true})
    })
    const pages = sides.map(async c=>watch(await c.newPage()))
    const [a,b] = await Promise.all(pages)
    for (let run=1;run<=10;run++) {
      const r=await f.room('표시 검수 '+run)
      await Promise.all(sides.map(async (c,index) => {
        await c.clearCookies()
        const cookie=[r.a,r.b][index].cookie()
        const split=cookie.indexOf('=')
        await c.addCookies([{name:cookie.slice(0,split),value:cookie.slice(split+1),url:f.origin,
          httpOnly:true,secure:true,sameSite:'Lax'}])
        await [a,b][index].goto(f.origin+'/?case='+r.caseId)
        await [a,b][index].getByRole('button',{name:'첫 의견 보내기'}).waitFor()
      }))
      await r.ready()
      await Promise.all([a,b].map(page=>page.getByLabel('내 주장').waitFor()))
      for (let seq=3;seq<=12;seq++) {
        const sender=seq%2?r.a:r.b
        const receiver=seq%2?b:a
        const accepted=await r.send(sender,'가상의 접수 문장 '+run+'-'+seq)
        assert.equal(accepted.status,201)
        try { await receiver.locator('.message-row[data-seq="'+seq+'"]').waitFor({ timeout:6000 }) } catch (error) {
          console.error('display timeout', { run, seq, hint: await receiver.locator('.connection-banner').textContent() })
          await shot(receiver,'latency-failed')
          throw error
        }
        const observed=await receiver.evaluate(number=>window.receiptAppearance[number],seq)
        assert.ok(Number.isFinite(observed),'missing receiver observation')
        const start=commits.get(r.caseId+':'+seq)
        assert.ok(Number.isFinite(start),'missing post-commit time')
        samples.push({case:run,seq,elapsed_ms:observed-start})
      }
      for (const page of [a,b]) {
        await page.waitForFunction(()=>document.querySelectorAll('.message-row').length===12)
        assert.equal(await page.locator('.message-row').count(),12)
        const numbers=await page.locator('.message-row').evaluateAll(nodes=>nodes.map(node=>node.dataset.seq))
        assert.equal(new Set(numbers).size,12)
      }
      console.log('Latency samples collected for case', run)
    }
  } finally {
    await Promise.all(sides.map(c=>c.close()))
    await f.close()
  }
  assert.equal(samples.length,100)
  assert.ok(samples.every(x=>x.elapsed_ms>=0))
  const sorted=samples.map(x=>x.elapsed_ms).sort((a,b)=>a-b)
  const summary={cases:10,accepted:100,missing:0,duplicate:0,p95_ms:sorted[Math.ceil(sorted.length*.95)-1],
    clock:'same-host post-commit observer and opposite-seat DOM',samples}
  if(evidence) await writeFile(join(evidence,'latency.json'),JSON.stringify(summary,null,2)+'\n')
  console.log(JSON.stringify({...summary,samples:undefined}))
  assert.ok(summary.p95_ms<=1000,'p95 exceeds 1s')
}
try {
  await flow()
  await baselineLatency()
  assert.deepEqual(errors,[])
} finally { await browser.close() }
