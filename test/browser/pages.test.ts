// Opens the built pages in a real browser: npm run build && npm run test:browser
import test, { after, afterEach, before } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import type { Browser, BrowserContext, Page } from 'playwright'
import { launch, serveFolder } from './serve.ts'

const dist = join(import.meta.dirname, '../../dist')
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }, DESK = { viewport: { width: 1280, height: 800 } }
let site: Awaited<ReturnType<typeof serveFolder>>, browser: Browser, base = ''
let context: BrowserContext | undefined, faults: string[] = []

before(async () => { site = await serveFolder(dist); base = site.url; browser = await launch() })
after(async () => { await browser?.close(); site?.close() })

async function open(path: string, size: object): Promise<Page> {
  faults = []
  context = await browser.newContext({ ...size, reducedMotion: 'reduce' })
  // Web fonts are the only thing from outside, and the pages must work without them.
  await context.route(u => !u.href.startsWith(base) && !/^(blob|data):/.test(u.href), r => r.fulfill({ status: 200, contentType: 'text/css', body: '' }))
  const p = await context.newPage()
  p.setDefaultTimeout(20_000)
  p.on('pageerror', e => faults.push(String(e.stack)))
  p.on('console', m => { if (m.type() === 'error') faults.push(m.text()) })
  await p.goto(base + path)
  return p
}
afterEach(async () => { await context?.close(); context = undefined; assert.deepEqual(faults, []) })

const fits = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
const shown = (p: Page, s: string) => p.locator(s).evaluate(e => e.checkVisibility())
/** Taps or clicks across a 3D view until the text shows this many atoms. */
async function pick(p: Page, canvas: string, text: string, n: number): Promise<void> {
  const b = (await p.locator(canvas).boundingBox())!
  for (let y = 0.2; y < 0.85; y += 0.05) for (let x = 0.1; x < 0.95; x += 0.1) {
    await p.mouse.click(b.x + b.width * x, b.y + b.height * y)
    if (((await p.textContent(text))!.match(/\(\d+\)/g) ?? []).length >= n) return
  }
  assert.fail(`no ${n} atoms found in ${canvas}`)
}

for (const [name, size] of [['a phone', PHONE], ['a desktop', DESK]] as const) {
  test(`the page of examples works on ${name}`, async () => {
    const p = await open('index.html', size)
    await p.waitForSelector('#fig svg'); await p.waitForSelector('#tilt svg')
    assert.equal(await p.locator('#legend div').count(), 2)
    assert.ok(await fits(p))
    await p.click('#presets [data-p=hbond]')
    assert.equal(await p.locator('#legend div').count(), 1)
    await p.locator('#ala canvas').scrollIntoViewIfNeeded()
    await pick(p, '#ala canvas', '#picktext', 3)
    await p.click('#add')
    assert.match(await p.innerText('#legend'), /θ\s+角度/)
    await p.locator('#sizes').scrollIntoViewIfNeeded()
    await p.waitForSelector('#sizes [aria-pressed=true]')
  })
  test(`only the molecule fills the window on ${name}, and the plots come back`, async () => {
    const p = await open('viewer.html#co2-graphene-3d', size)
    await p.waitForSelector('body.ready')
    assert.equal(await p.textContent('#now'), '1000 ps')
    for (const s of ['header', '#side', '#paper', '#more', '#look']) assert.equal(await shown(p, s), false, s)
    assert.ok(await p.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.querySelector('#view')!.clientHeight > innerHeight * 0.8))
    await p.click('#run')
    await p.waitForFunction(() => document.querySelector('#now')!.textContent !== '1000 ps')
    await p.click('#run')
    await p.click('#full')
    await p.waitForSelector('#ads-tilt svg'); await p.waitForSelector('#fig svg')
    assert.equal(new URL(p.url()).hash, '#co2-graphene')
    assert.ok(await fits(p))
    await p.click('#only')
    assert.equal(await shown(p, '#side'), false)
  })
}

test('the example on a stepped surface opens by its address, and measures distances', async () => {
  const p = await open('viewer.html#cu-co', DESK)
  await p.waitForSelector('#ads-tilt svg')
  assert.equal(await p.textContent('#now'), '20 ps')
  assert.match(await p.innerText('#side'), /Distance to surface/)
  assert.match(await p.innerText('#about'), /MACE/)
})

test('the figure follows its JSON, and wrong JSON changes nothing', async () => {
  const p = await open('index.html', DESK)
  await p.waitForSelector('#fig svg')
  const spec = JSON.parse(await p.inputValue('#spec')), before = await p.innerHTML('#fig')
  await p.fill('#spec', '{')
  await p.waitForFunction(() => document.querySelector('#specmsg')!.textContent)
  assert.equal(await p.innerHTML('#fig'), before)
  await p.fill('#spec', JSON.stringify({ ...spec, measurements: [{ label: '<b>x', atoms: [0, 5] }] }))
  await p.waitForFunction(() => document.querySelectorAll('#legend div').length === 1)
  assert.match(await p.innerText('#legend'), /<b>x/)
  assert.equal(await p.textContent('#specmsg'), '')
  const file = p.waitForEvent('download')
  await p.click('#svgout')
  assert.equal((await file).suggestedFilename(), 'dihedra-figure.svg')
})

test('the 3D views are not empty', async () => {
  const p = await open('viewer.html#ala2-3d', DESK)
  await p.waitForSelector('body.ready')
  // A picture of one colour compresses to almost nothing.
  await p.waitForTimeout(300)
  await p.evaluate(() => { document.querySelector<SVGElement>('#over')!.style.display = 'none' })
  const png = await p.locator('#view').screenshot()
  assert.ok(png.length > 20_000, `${png.length} bytes`)
})

for (const [name, size] of [['a phone', PHONE], ['a desktop', DESK]] as const) {
  test(`the averaged frames are chosen on the time axis, and the plots go to a moment, on ${name}`, async () => {
    const p = await open('viewer.html#box', size)
    await p.waitForSelector('#strips svg'); await p.waitForSelector('#fig svg')
    const all = (await p.textContent('#spantext'))!, bar = p.locator('#spanbar')
    assert.match(all, /全体/)
    // The whole run contains the settling, and the page says so.
    assert.match(await p.innerText('#list .m small'), /まだ落ち着いていない部分/)
    await bar.scrollIntoViewIfNeeded()
    const b = (await bar.boundingBox())!, y = b.y + b.height / 2
    await p.mouse.move(b.x + b.width * 0.25, y); await p.mouse.down(); await p.mouse.move(b.x + b.width * 0.6, y); await p.mouse.move(b.x + b.width + 9, y); await p.mouse.up()
    assert.match((await p.textContent('#spantext'))!, /50〜200 ps \(301コマ\)/)
    assert.equal(await p.textContent('#now'), '0 ps')
    assert.match(await p.innerText('#list .m small'), /平均 [01]\.\d+ ± 0\.00\d+ g\/cm³/)
    await p.waitForFunction(() => /from 50 ps to 200 ps/.test(document.querySelector('#caption')!.textContent!))
    // The left edge is moved on its own.
    await p.mouse.move(b.x + b.width * 0.25, y); await p.mouse.down(); await p.mouse.move(b.x + b.width * 0.5, y); await p.mouse.up()
    assert.match((await p.textContent('#spantext'))!, /100〜200 ps/)
    // Pressing a plot shows that moment and leaves the interval alone.
    const s = (await p.locator('#strips').boundingBox())!
    await p.mouse.click(b.x + b.width * 0.75, s.y + 60)
    await p.waitForFunction(() => document.querySelector('#now')!.textContent === '150 ps')
    assert.match((await p.textContent('#spantext'))!, /100〜200 ps/)
    await p.click('#spanto')
    assert.match((await p.textContent('#spantext'))!, /100〜150 ps/)
    await p.click('#spanall')
    assert.equal(await p.textContent('#spantext'), all)
    assert.ok(await fits(p))
  })
}
