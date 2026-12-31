// Installs what npm would publish in another app, and uses it there: npm run build:package && npm run test:package
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import type { Browser, Page } from 'playwright'
import type { Viewer } from '../../src/viewer/viewer.ts'
import type { Kit } from './app/src/main.tsx'
import { launch, serveFolder } from '../browser/serve.ts'

declare global { interface Window { kit: Kit; v: Viewer; seen: unknown[]; box: HTMLElement } }

const root = join(import.meta.dirname, '../..'), dir = mkdtempSync(join(tmpdir(), 'dihedra-app-')), run = promisify(execFile)
const npm = (...a: string[]) => execFileSync('npm', [...a, '--no-audit', '--no-fund'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
/** What a strict site allows. Data addresses are for the picture that image() makes. */
const POLICY = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:"
let tarball = '', site: Awaited<ReturnType<typeof serveFolder>>, browser: Browser, page: Page
const faults: string[] = []

before(async () => {
  cpSync(join(import.meta.dirname, 'app'), dir, { recursive: true, filter: f => !/node_modules|dist$/.test(f) })
  npm('ci')
  tarball = join(dir, JSON.parse(npm('pack', join(root, 'build/npm'), '--json'))[0].filename)
  npm('install', '--no-save', tarball)
})
after(async () => { await browser?.close(); site?.close(); rmSync(dir, { recursive: true, force: true }) })

test('the package stays small', async t => {
  const packed = statSync(tarball).size
  t.diagnostic(`npm download ${(packed / 1e3).toFixed(0)} kB`)
  assert.ok(packed < 195e3, `the package has ${packed} bytes`)
  // Minified and compressed, as a browser downloads it.
  for (const [what, code, limit] of [
    ['viewer', "export { Viewer } from 'dihedra/viewer'", 24e3],
    ['viewer and workers', "export { Viewer } from 'dihedra/viewer'; export { openInWorkers } from 'dihedra/workers'", 25e3],
    ['viewer and arrays', "export { Viewer } from 'dihedra/viewer'; export { fromArrays } from 'dihedra'", 25e3],
    ['viewer and meshes', "export { Viewer } from 'dihedra/viewer'; export * from 'dihedra/meshes'", 27e3],
    ['worker', "import 'dihedra/worker'", 34e3],
  ] as const) {
    const r = await build({ stdin: { contents: code, resolveDir: dir }, bundle: true, minify: true, format: 'esm', write: false, logLevel: 'silent' }), size = gzipSync(r.outputFiles[0].contents).length
    t.diagnostic(`${what} ${(size / 1e3).toFixed(1)} kB`)
    assert.ok(size < limit && size > 5e3, `${what}: ${size} bytes`)
  }
})

test('the library and the command run in Node', async () => {
  writeFileSync(join(dir, 'use.mjs'), `import { fromArrays, seriesFrom } from 'dihedra'
import { openFile } from 'dihedra/node'
const [d] = await seriesFrom(fromArrays({ symbols: ['O', 'H'], positions: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 2] }), [{ label: 'd', atoms: [0, 1] }])
console.log([...d].join(), (await openFile(process.argv[2], process.argv[3])).n)`)
  const data = join(root, 'test/data')
  assert.equal((await run(process.execPath, ['use.mjs', join(data, 'nocell.dcd'), join(data, 'water.gro')], { cwd: dir })).stdout, '1,2 12\n')
  const info = await run(join(dir, 'node_modules/.bin/dihedra'), ['info', join(root, 'examples/ala2.dtrj')], { cwd: dir })
  assert.equal(JSON.parse(info.stdout).atoms, 22)
})
test('the command writes a PNG once dihedra-png is there, and says so before', async () => {
  const args = ['figure', join(root, 'examples/ala2.dtrj'), join(root, 'examples/ramachandran.json'), '-o', 'a.png', '--dpi', '80'], cli = join(dir, 'node_modules/.bin/dihedra')
  await assert.rejects(run(cli, args, { cwd: dir }), /npm install dihedra-png/)
  const png = JSON.parse(npm('pack', join(root, 'png'), '--json'))[0].filename
  npm('install', '--no-save', tarball, join(dir, png))
  await run(cli, args, { cwd: dir })
  assert.equal(readFileSync(join(dir, 'a.png')).toString('latin1', 1, 4), 'PNG')
})

test('another app compiles with it', async () => {
  await run(process.execPath, ['node_modules/typescript/bin/tsc'], { cwd: dir }).catch(e => assert.fail(e.stdout))
  await run('npm', ['run', 'build'], { cwd: dir })
  assert.ok(readdirSync(join(dir, 'dist/assets')).some(f => /worker.*\.js$/.test(f)))
  site = await serveFolder(join(dir, 'dist'), { 'content-security-policy': POLICY })
  browser = await launch()
  page = await browser.newPage({ viewport: { width: 1000, height: 1100 } })
  page.setDefaultTimeout(20_000)
  page.on('pageerror', e => faults.push(String(e.stack)))
  page.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/due to ReadPixels/.test(m.text())) faults.push(m.text()) })
  await page.goto(site.url)
})

/** The colour at a place in the picture that image() gives, from 0 to 1 in both directions. */
const colour = (x: number, y: number) => page.evaluate(async ([x, y]) => {
  const b = await createImageBitmap(await window.v.image()), c = new OffscreenCanvas(b.width, b.height).getContext('2d')!
  c.drawImage(b, 0, 0)
  return [...c.getImageData(Math.floor(x * b.width), Math.floor(y * b.height), 1, 1).data].slice(0, 3)
}, [x, y])
/** Makes the viewer that the tests below use. */
const fresh = (options: object = {}) => page.evaluate(async o => {
  window.v?.destroy()
  const { Viewer, water } = window.kit
  window.box = document.getElementById('bare')!
  window.v = new Viewer(window.box, o)
  window.seen = []
  for (const e of ['select', 'pick', 'frame', 'stop', 'view', 'error'] as const) window.v.on(e, x => { window.seen.push([e, e === 'view' ? 'moved' : x instanceof Error ? x.message : x]) })
  // The oxygen is in the middle, and 5 Å fill the height.
  return window.v.load(water, { view: { center: [0, 0, 0], extent: 2.5 } })
}, options)
const seen = () => page.evaluate(() => window.seen.splice(0))
const middle = async () => { await page.locator('#bare').scrollIntoViewIfNeeded(); const b = (await page.locator('#bare').boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2, k: b.height / 5 } }

test('two views in a React app share a selection, and follow a frame', async () => {
  // Strict mode mounts everything twice, so a view that is not cleaned up would show here.
  assert.equal(await page.locator('.box canvas').count(), 2)
  const b = (await page.locator('.box canvas').first().boundingBox())!
  await page.waitForFunction(() => document.querySelectorAll('.box svg').length === 2)
  await page.waitForTimeout(300)
  // The oxygen is near the middle of the picture.
  for (let y = 0.35; y < 0.7 && !(await page.textContent('#selection')); y += 0.05) for (let x = 0.35; x < 0.7 && !(await page.textContent('#selection')); x += 0.05) await page.mouse.click(b.x + b.width * x, b.y + b.height * y)
  assert.match((await page.textContent('#selection'))!, /^\d/)
  await page.waitForFunction(() => [...document.querySelectorAll('.box svg')].every(s => s.querySelector('circle')))
  await page.click('#next')
  await page.click('#fewer'); await page.click('#fewer')
  assert.equal(await page.locator('.box canvas').count(), 0)
})

test('what is set is drawn', async () => {
  assert.equal(await fresh({ view: { background: '#204060' } }), true)
  const { x: w, y: h } = { x: 0.5, y: 0.5 }
  assert.deepEqual(await colour(0.02, 0.02), [0x20, 0x40, 0x60])
  const red = await colour(w, h)
  assert.ok(red[0] > red[1] + 60 && red[0] > red[2] + 60, `oxygen is ${red}`)
  await page.evaluate(() => window.v.set({ colors: { O: '#00ff00' } }))
  const green = await colour(w, h)
  assert.ok(green[1] > green[0] + 60, `oxygen is ${green}`)
  // Halfway along a bond there is a stick, and nothing without bonds.
  const bond = [0.5 + (0.48 * 40) / 300, 0.5] as const
  assert.notDeepEqual(await colour(...bond), [0x20, 0x40, 0x60])
  await page.evaluate(() => window.v.set({ bonds: false }))
  assert.deepEqual(await colour(...bond), [0x20, 0x40, 0x60])
  // The edge of the cell along x starts at the origin and leaves the picture on the right.
  const edge = () => page.evaluate(async () => { const b = await createImageBitmap(await window.v.image()), c = new OffscreenCanvas(b.width, b.height).getContext('2d')!; c.drawImage(b, 0, 0); const d = c.getImageData(b.width - 20, 0, 1, b.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] !== 0x20) n++; return n })
  assert.equal(await edge(), 0)
  await page.evaluate(() => window.v.set({ cell: true }))
  assert.ok((await edge()) > 0)
  await page.evaluate(() => window.v.set({ lines: [{ label: 'a & b\u00a0c', atoms: [1, 0, 2] }], marks: [{ atoms: [0] }] }))
  await page.evaluate(() => window.v.image())
  assert.match((await page.textContent('#bare svg'))!, /a & b\u00a0c 68\.8°/)
  assert.deepEqual(await seen(), [])
})

test('size, gloss and light change what is drawn', async () => {
  const bg = [0x20, 0x40, 0x60], sum = (c: number[]) => c[0] + c[1] + c[2]
  await fresh({ view: { background: '#204060', solvent: 'show', style: 'soft' } })
  const set = (look: object) => page.evaluate(l => window.v.set(l), look)
  // 1.2 Å below the oxygen, in a picture that is 5 Å high: outside the small ball, and inside the van der Waals ball of 1.52 Å.
  const below = [0.5, 0.5 + 1.2 / 5] as const, bond = [0.5 + (0.48 * 40) / 300, 0.5] as const
  assert.deepEqual(await colour(...below), bg)
  await set({ view: { spheres: 'vdw' } }); assert.notDeepEqual(await colour(...below), bg)
  await set({ view: { spheres: 'small', bondScale: 0 } }); assert.deepEqual(await colour(...bond), bg)
  await set({ view: { bondScale: 1 }, sizes: [4, 1, 1] }); assert.notDeepEqual(await colour(...below), bg)
  await set({ colors: [undefined, '#00ff00'] }); assert.ok((await colour(0.5, 0.5))[0] > 100, 'an atom without a colour keeps that of its element')
  // The highlight of a big ball, up and to the left of its middle.
  const spot = async () => { let best = 0; for (let x = 0.44; x < 0.5; x += 0.01) for (let y = 0.36; y < 0.5; y += 0.02) best = Math.max(best, (await colour(x, y))[2]); return best }
  const usual = await spot()
  await set({ gloss: 0 }); const matte = await spot()
  await set({ gloss: 1 }); const polished = await spot()
  assert.ok(matte < usual - 20 && usual < polished - 20, `${matte} ${usual} ${polished}`)
  const place = [0.5, 0.46] as const
  await set({ gloss: 0 }); const lit = await colour(...place)
  await set({ light: { direct: 0.2 } }); assert.ok(sum(await colour(...place)) < sum(lit) - 60)
  await set({ light: { direct: 1, color: '#00ff00' } }); assert.ok((await colour(...place))[0] < lit[0] - 40)
  assert.deepEqual(await seen(), [])
})

test('atoms have outlines unless the style is soft', async () => {
  await fresh({ view: { background: '#204060', solvent: 'show' } })
  // Down across the lower rim of the oxygen, 0.35 Å from the middle.
  const darkest = async () => { let d = 999; for (let y = 0.3; y < 0.45; y += 1 / 60) d = Math.min(d, (await colour(0.5, 0.5 + y / 5)).reduce((a, b) => a + b)); return d }
  assert.ok((await darkest()) < 60)
  await page.evaluate(() => window.v.set({ view: { style: 'soft' } })); assert.ok((await darkest()) > 100)
})

test('surfaces are drawn in front of, behind and through each other', async () => {
  await fresh({ view: { background: '#ffffff', solvent: 'show' } })
  // Balls of 0.8 Å: one 1.5 Å in front of the oxygen, one behind it, and a line that crosses the picture below.
  await page.evaluate(() => {
    const { isosurface, meshes, tube } = window.kit, n = 31, values = new Float32Array(n ** 3)
    for (let i = 0, o = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) values[o++] = 1 - Math.hypot(i - 15, j - 15, k - 15) / 10
    const ball = (z: number) => isosurface({ origin: [-1.5, -1.5, z - 1.5], steps: [0.1, 0, 0, 0, 0.1, 0, 0, 0, 0.1], size: [n, n, n], values }, 0.2)
    Object.assign(window, { put: (front: number, back: number) => window.v.set({ meshes: meshes([{ ...ball(1.5), color: '#0000ff', opacity: front }, { ...ball(-1.5), color: '#00ff00', opacity: back }, { ...tube([-9, -1.5, 0, 9, -1.5, 0], 0.2), color: '#ff00ff' }]) }) })
  })
  const put = (front: number, back: number) => page.evaluate(([f, b]) => (window as never as { put(f: number, b: number): void }).put(f, b), [front, back]), near = [0.5 + 0.6 / 7.5, 0.5 + 0.35 / 5] as const
  await put(1, 1)
  const [r, g, b] = await colour(0.5, 0.5)
  assert.ok(b > 80 && r < b / 2 && g < b / 2, 'a solid surface covers what is behind it')
  const line = await colour(0.1, 0.5 + 1.5 / 5)
  assert.ok(line[0] > 100 && line[1] < line[0] / 2 && line[2] > 100, `the line is ${line}`)
  await put(0.5, 0.5)
  const [r2, , b2] = await colour(0.5, 0.5)
  assert.ok(r2 > r + 40 && b2 > 60, 'red oxygen shows through')
  const both = await colour(...near)
  await put(0.5, 0)
  const front = await colour(...near)
  assert.ok(both[0] < front[0] - 20 && both[1] > both[0] + 10, `behind the front ball is the green one: ${both}, ${front}`)
  // From the other side the green ball is in front, and the sorting follows.
  await put(1, 0.5)
  await page.evaluate(() => window.v.set({ view: { rotation: window.kit.direction(180, 0) } }))
  const back = await colour(0.5, 0.5)
  await put(1, 1)
  const wall = await colour(0.5, 0.5)
  assert.ok(back[0] > wall[0] + 25 && back[1] > back[2] + 20, `the oxygen is seen through green: ${back}, ${wall}`)
  // fit() makes room for the line, and another system starts without surfaces.
  assert.ok(await page.evaluate(() => { window.v.fit(); return window.v.view.extent > 9 }))
  await page.evaluate(async () => { await window.v.load(window.kit.water, { view: { center: [0, 0, 0], extent: 2.5 } }) })
  assert.deepEqual(await colour(0.1, 0.5 + 1.5 / 5), [255, 255, 255])
  assert.deepEqual(await seen(), [])
})

test('labels, places on the picture, and a picture of any size', async () => {
  await fresh()
  const r = await page.evaluate(async () => {
    const { v, kit } = window
    v.set({ labels: [{ atoms: [1, 2], text: 'site <1>', color: '#ff0000' }], view: { background: '#204060' } })
    await v.image()
    const canvas = document.querySelector<HTMLCanvasElement>('#bare canvas')!, was = [canvas.width, canvas.height]
    const b = await createImageBitmap(await v.image({ width: 640, height: 480 })), c = new OffscreenCanvas(640, 480).getContext('2d')!
    c.drawImage(b, 0, 0)
    let red = 0
    const d = c.getImageData(0, 0, 640, 480).data
    for (let i = 0; i < d.length; i += 4) if (d[i] === 255 && !d[i + 1] && !d[i + 2]) red++
    const [x, y] = v.project([1, 0, 0]), text = document.querySelector('#bare svg')!.textContent
    v.set({ view: { rotation: kit.direction(90, 0) } })
    const turned = v.project([1, 0, 0])
    v.set({ view: { rotation: kit.direction(0, 90) } })
    return { size: [b.width, b.height], was, is: [canvas.width, canvas.height], red, x, y, text, turned, up: v.project([0, 1, 0]) }
  })
  assert.deepEqual([r.size, r.is], [[640, 480], r.was])
  assert.match(r.text!, /site <1>/)
  assert.ok(r.red > 40, 'the dot of the label is in the larger picture')
  assert.deepEqual([r.x, r.y].map(Math.round), [150 + 40, 100])
  // Turned to the right by a quarter, x points away from the reader. Tipped forward by a quarter, y points at the reader.
  assert.deepEqual([...r.turned, ...r.up].map(Math.round), [150, 100, -1, 150, 100, 1])
})

test('clicks select atoms, and only what the reader does is reported', async () => {
  await fresh()
  const { x, y, k } = await middle()
  await page.mouse.click(x, y); await page.mouse.click(x + 0.96 * k, y)
  assert.deepEqual(await seen(), [['select', [0]], ['pick', 0], ['select', [0, 1]], ['pick', 1]])
  await page.waitForFunction(() => document.querySelector('#bare svg')!.textContent!.includes('0.96 Å'))
  await page.mouse.click(x - 2 * k, y)
  assert.deepEqual(await seen(), [['pick', -1]])
  await page.evaluate(async () => { window.v.set({ selection: [2], view: { extent: 3 } }); await window.v.seek(4); window.v.fit() })
  await page.waitForTimeout(100)
  assert.deepEqual(await seen(), [])
  const before = await page.evaluate(() => window.v.view)
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 40, y, { steps: 4 }); await page.mouse.up()
  await page.waitForFunction(() => window.seen.length)
  assert.ok((await seen()).every(e => String(e) === 'view,moved'))
  assert.notDeepEqual((await page.evaluate(() => window.v.view)).rotation, before.rotation)
})

test('playback reports its frames, and stops at the end', async () => {
  await fresh({ speed: 60, loop: false })
  await middle()
  await page.evaluate(async () => { await window.v.seek(15); window.v.play() })
  await page.waitForFunction(() => window.seen.some(e => String(e).startsWith('stop')))
  assert.deepEqual((await seen()).map(String), ['frame,16', 'frame,17', 'frame,18', 'frame,19', 'stop,'])
  assert.deepEqual(await page.evaluate(() => [window.v.frame, window.v.length, window.v.playing]), [19, 20, false])
})

test('a frame that cannot be read stops playback and is reported', async () => {
  await fresh({ speed: 60 })
  await middle()
  const told = await page.evaluate(async () => {
    const positions = new Float64Array(12); positions[3] = 1; positions[9] = NaN
    await window.v.load(window.kit.fromArrays({ symbols: ['O', 'H'], positions }))
    const e = await window.v.seek(1).then(() => '', e => e.message)
    window.v.play()
    return e
  })
  assert.equal(told, 'Frame 1 has no position for atom 1.')
  await page.waitForFunction(() => !window.v.playing)
  assert.deepEqual((await seen()).map(String), ['error,Frame 1 has no position for atom 1.', 'stop,'])
})

test('wrong values are refused, and change nothing', async () => {
  await fresh()
  const messages = await page.evaluate(async () => {
    const { v } = window, was = JSON.stringify([v.view, v.selection]), out: string[] = []
    for (const change of [{ selection: [3] }, { view: { extent: NaN } }, { colors: { O: 'red"/><script>' } }, { lines: [{ atoms: [0] }] }, { speed: 0 }, { gloss: 2 }, { sizes: [1] }, { labels: [{ atoms: [], text: '' }] }, { light: { color: 'red' } }] as object[]) try { v.set(change); out.push('accepted') } catch (e) { out.push((e as Error).message) }
    try { await v.load(window.kit.water, { bonds: [[0, 9]] }); out.push('accepted') } catch (e) { out.push((e as Error).message) }
    if (JSON.stringify([v.view, v.selection]) !== was) out.push('changed')
    return out
  })
  assert.equal(messages.length, 10)
  for (const [i, m] of [/below 3/, /view\.extent/, /#ff8800/, /2 to 4/, /speed/, /gloss/, /each of the 3/, /at least one/, /#ff8800/, /below 3/].entries()) assert.match(messages[i], m)
})

test('files open in workers with the same result as on the page', async () => {
  await fresh()
  const files = ['nocell.dcd', 'water.gro'].map(name => ({ name, bytes: [...readFileSync(join(root, 'test/data', name))] }))
  const r = await page.evaluate(async files => {
    const { openInWorkers, openFiles, worker } = window.kit, blobs = files.map(f => ({ name: f.name, blob: new Blob([new Uint8Array(f.bytes)]) }))
    const far = await openInWorkers(blobs, worker), near = await openFiles(blobs), last = near.length - 1
    const shown = await window.v.load(far, { frame: last })
    const same = JSON.stringify([...(await far.read(last)).pos]) === JSON.stringify([...(await near.read(last)).pos])
    const alone = await openInWorkers(blobs.slice(0, 1), worker).then(() => '', e => e.name)
    await far.close!()
    const closed = await far.read(0).then(() => '', e => e.message)
    const missing = await openInWorkers(blobs, () => new Worker('/nothing.js', { type: 'module' })).then(() => '', e => e.message)
    return { shown, same, alone, closed, missing, frame: window.v.frame, last }
  }, files)
  assert.deepEqual({ ...r, missing: '' }, { shown: true, same: true, alone: 'NeedsTopology', closed: 'The source is closed.', missing: '', frame: r.last, last: r.last })
  assert.match(r.missing, /worker did not start/)
  // The browser itself complains about the file that is missing on purpose.
  faults.splice(0, faults.length, ...faults.filter(f => !/404/.test(f)))
})

test('the last load wins, and a view that is gone stays quiet', async () => {
  const r = await page.evaluate(async () => {
    const { v, kit: { Viewer, water } } = window
    const both = await Promise.all([v.load(water), v.load(water, { frame: 3 })]), frame = v.frame
    const w = new Viewer(document.getElementById('bare')!), late = w.load(water)
    w.destroy(); w.destroy()
    return { both, frame, late: await late, left: document.querySelectorAll('#bare canvas').length }
  })
  assert.deepEqual(r, { both: [false, true], frame: 3, late: false, left: 1 })
})

test('views give their GPU context back, so a page can make many one after another', async () => {
  await fresh()
  const alive = await page.evaluate(async () => {
    // Browsers keep about 16 contexts, and take the oldest away beyond that.
    for (let i = 0; i < 40; i++) { const w = new window.kit.Viewer(document.getElementById('bare')!); await w.load(window.kit.water); w.destroy() }
    return !document.querySelector<HTMLCanvasElement>('#bare canvas')!.getContext('webgl2')!.isContextLost()
  })
  assert.ok(alive)
})

test('the view fills its place, follows its size, and comes back after the GPU was taken away', async () => {
  await fresh()
  const size = () => page.evaluate(() => { const c = document.querySelector<HTMLCanvasElement>('#bare canvas')!; return [c.clientWidth, c.clientHeight, c.width, c.height] })
  await middle()
  await page.waitForFunction(() => document.querySelector<HTMLCanvasElement>('#bare canvas')!.width === 300)
  assert.deepEqual(await size(), [300, 200, 300, 200])
  await page.evaluate(() => { window.box.style.width = '360px' })
  await page.waitForFunction(() => document.querySelector<HTMLCanvasElement>('#bare canvas')!.width === 360)
  const was = await colour(0.5, 0.5)
  await page.evaluate(async () => {
    const c = document.querySelector<HTMLCanvasElement>('#bare canvas')!, x = c.getContext('webgl2')!.getExtension('WEBGL_lose_context')!
    const event = (n: string) => new Promise(r => c.addEventListener(n, r, { once: true }))
    const lost = event('webglcontextlost'); x.loseContext(); await lost
    await new Promise(r => setTimeout(r, 50))
    const back = event('webglcontextrestored'); x.restoreContext(); await back
  })
  assert.deepEqual(await colour(0.5, 0.5), was)
})

test('nothing was reported to the console', () => assert.deepEqual(faults, []))
