import type { Measurement, Trajectory } from '../core/types.ts'
import { chain, kindOf, value } from '../core/measure.ts'
import { minImage } from '../core/cell.ts'
import type { Rdf } from '../core/rdf.ts'
import { summary } from '../core/stats.ts'
import { fit, MAX_MEASUREMENTS, normalizeSpec, type PanelKind, type Spec } from '../spec.ts'
import { Scene } from '../figure/scene.ts'
import { buildFigure, energyMap, strip, type Figure } from '../figure/figure.ts'
import { anchor, formatValue, labelText, placeLabels } from '../figure/labels.ts'
import { esc, n2, PAPER, type Plot, type Theme } from '../figure/svg.ts'
import { Renderer } from './renderer.ts'
import { Movie } from './movie.ts'
import { Remote, type Job } from './remote.ts'
import { AdsorptionView, adsorptionMessage } from './adsorption.ts'
import { waterBox } from './bench.ts'
import { prepareSave, save, toPng } from './export.ts'

const $ = <T extends Element = HTMLElement>(id: string): T => document.getElementById(id) as unknown as T
const input = (id: string) => $<HTMLInputElement & HTMLSelectElement>(id)
const SCREEN: Theme = { ink: 'var(--ink)', muted: 'var(--mute)', axis: 'var(--mute)', grid: 'var(--rule)', surface: 'var(--bg)', series: ['var(--s0)', 'var(--s1)', 'var(--s2)', 'var(--s3)'] }
const PANEL_NAMES: Record<PanelKind, string> = { structure: '構造', timeseries: '時系列', distribution: '分布', fes: '自由エネルギー図', rdf: '動径分布関数 g(r)', heights: '吸着: 高さの時間変化', coverage: '吸着: 吸着数', profile: '吸着: 高さごとの密度', tilt: '吸着: 傾き' }
const KIND = { distance: '距離', angle: '角度', dihedral: '二面角' }

const SAMPLES: { id: string; name: string; file: string; spec: object }[] = [
  { id: 'ala2', name: 'アラニンジペプチド', file: 'examples/ala2.dtrj', spec: { time: { perFrame: 1, unit: 'ps' }, measurements: [{ label: 'φ', atoms: [4, 6, 8, 14] }, { label: 'ψ', atoms: [6, 8, 14, 16] }], view: { rotation: rot(-0.5, 0.35), extent: 5 } } },
  { id: 'co2-graphene', name: 'グラフェンに吸着するCO2', file: 'examples/co2-graphene.dtrj', spec: { frame: 200, time: { perFrame: 5, unit: 'ps' }, adsorption: { start: 60, track: [896] }, view: { rotation: [1, 0, 0, 0, 0, 1, 0, -1, 0], extent: 20 } } },
  { id: 'ala2-water', name: 'アラニンジペプチド 水中', file: 'examples/ala2-water.dtrj', spec: { time: { perFrame: 1, unit: 'ps' }, measurements: [{ label: 'φ', atoms: [4, 6, 8, 14] }, { label: 'ψ', atoms: [6, 8, 14, 16] }], view: { rotation: rot(-0.5, 0.35), solvent: 'thin' }, figure: { panels: ['structure', 'timeseries', 'distribution', 'rdf'] } } },
]

let t: Trajectory, scene: Scene, spec: Spec
let picked: number[] = []
let playing = false
/** When the last frame was shown while playing, or 0 to start counting at the next tick. */
let shownAt = 0
let sampleId = ''
let renderer: Renderer
let ads: AdsorptionView
let figure: Figure | null = null
let plots: Plot[] = []
let map: ReturnType<typeof energyMap> | null = null
let movie: Movie
/** Reads the file for the screen, for the passes over all frames, and finds bonds. The page itself only draws. */
const reader = new Remote('worker.js'), scanner = new Remote('worker.js')
const helpers = Array.from({ length: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 3)) }, () => new Remote('worker.js'))
/** Values of a measurement at every frame. NaN where they are not known yet. */
type Series = { v: Float64Array; known: number; job: Job<null> }
const seriesCache = new Map<string, Series>()
const rdfCache = new Map<string, Rdf | Error>()
const ser = (atoms: number[]): Float64Array => scan(atoms).v
function scan(atoms: number[]): Series {
  const k = atoms.join(), old = seriesCache.get(k)
  if (old) return old
  // Measurements that are asked for together share one pass over the file.
  batch ??= startBatch()
  const at = batch.lists.push(atoms) - 1, { got } = batch
  const s: Series = { v: new Float64Array(movie.length).fill(NaN), known: 0, job: batch.job }
  got.push((from, values) => { s.v.set(values[at], from); s.known = from + values[at].length })
  seriesCache.set(k, s)
  return s
}
/** The value on screen, which is known before the pass over all frames has reached it. */
const nowOf = (atoms: number[]): number => value(chain(t.frames[spec.frame], atoms, minImage(t.cells[spec.frame])))
type Batch = { lists: number[][]; got: ((from: number, values: Float64Array[]) => void)[]; job: Job<null> }
let batch: Batch | null = null
function startBatch(): Batch {
  const b = { lists: [], got: [] } as unknown as Batch, m = movie
  let ask: Job<null> | undefined
  b.job = Promise.resolve().then(() => {
    batch = null
    return (ask = scanner.ask('series', { measurements: b.lists.map(atoms => ({ label: '', atoms })) }, p => { for (const g of b.got) g(p.from, p.values); if (m === movie) scanned() }))
  }) as Job<null>
  b.job.cancel = () => ask?.cancel()
  b.job.catch(e => { if (m === movie) $('scan').textContent = `読み取りに失敗: ${(e as Error).message}` })
  return b
}
let scanTimer = 0
/** Shows the values found so far, a few times per second. */
function scanned(): void {
  const all = spec.measurements.map(m => scan(m.atoms).known), least = Math.min(movie.length, ...all)
  $('scan').textContent = least < movie.length ? `全コマを測定中 ${Math.floor((least / movie.length) * 100)}%` : ''
  scanTimer ||= window.setTimeout(() => { scanTimer = 0; listStats(); drawPlots() }, least < movie.length ? 400 : 0)
}
const name = (i: number) => (t.names?.[i] ?? t.symbols[i]) + `(${i})`
const fmt = (v: number, atoms: number[]) => formatValue(v, kindOf({ label: '', atoms })) || '–'

function rot(yaw: number, pitch: number, r = [1, 0, 0, 0, 1, 0, 0, 0, 1]): number[] {
  const [c, s, C, S] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)]
  const m = [c, 0, s, S * s, C, -S * c, -C * s, S, C * c]
  const o = [0, 1, 2].flatMap(i => [0, 1, 2].map(j => m[3 * i] * r[j] + m[3 * i + 1] * r[3 + j] + m[3 * i + 2] * r[6 + j]))
  // Re-orthonormalise, or rounding slowly shears the view.
  const n = (a: number[]) => { const l = Math.hypot(...a); return a.map(x => x / l) }
  const x = n(o.slice(0, 3)), d = o[3] * x[0] + o[4] * x[1] + o[5] * x[2]
  const y = n([o[3] - d * x[0], o[4] - d * x[1], o[5] - d * x[2]])
  return [...x, ...y, x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]]
}

// ---- 3D view

let dirty = true
const redraw = () => { dirty = true }
const project = (p: number[]): [number, number, number] => {
  const c = renderer.canvas, k = Math.min(c.clientWidth, c.clientHeight) / 2 / spec.view.extent, R = spec.view.rotation, q = spec.view.center
  const d = [p[0] - q[0], p[1] - q[1], p[2] - q[2]]
  return [c.clientWidth / 2 + k * (R[0] * d[0] + R[1] * d[1] + R[2] * d[2]), c.clientHeight / 2 - k * (R[3] * d[0] + R[4] * d[1] + R[5] * d[2]), R[6] * d[0] + R[7] * d[1] + R[8] * d[2]]
}
function overlay(): void {
  const p = t.frames[spec.frame], mi = minImage(t.cells[spec.frame]), dark = spec.view.background === 'dark'
  const k = Math.min(renderer.canvas.clientWidth, renderer.canvas.clientHeight) / 2 / spec.view.extent
  const halo = dark ? '#12161c' : '#ffffff', ink = dark ? '#ffffff' : '#101418'
  const text = (x: number, y: number, s: string, size = 15) => `<text x="${n2(x)}" y="${n2(y)}" text-anchor="middle" font-size="${n2(size)}" font-weight="700" fill="${ink}" stroke="${halo}" stroke-width="5" stroke-linejoin="round" paint-order="stroke">${esc(s)}</text>`
  let s = ''
  for (const m of ads.marks()) for (const i of Array.from(m.atoms)) { const q = project([p[3 * i], p[3 * i + 1], p[3 * i + 2]]); s += `<circle cx="${n2(q[0])}" cy="${n2(q[1])}" r="${n2(scene.radius(i, spec.view) * k + 4)}" fill="none" stroke="${m.color}" stroke-width="3"/>` }
  const labels: { at: [number, number]; text: string }[] = []
  const one = (atoms: number[], color: string, label: string, off: number) => {
    const q = chain(p, atoms, mi).map(project)
    s += `<path d="M${q.map(a => `${n2(a[0])} ${n2(a[1])}`).join('L')}" fill="none" stroke="${color}" stroke-width="4" stroke-linecap="round" stroke-dasharray="9 7" stroke-dashoffset="${off * 8}"/>`
    labels.push({ at: anchor(q), text: labelText({ label, atoms }, nowOf(atoms), spec.view.values) })
  }
  spec.measurements.forEach((m, i) => one(m.atoms, `var(--s${i})`, m.label, i))
  if (picked.length > 1) one(picked, ink, '', 0)
  picked.forEach((a, i) => {
    const q = project([p[3 * a], p[3 * a + 1], p[3 * a + 2]]), r = scene.radius(a, spec.view) * k
    s += `<circle cx="${n2(q[0])}" cy="${n2(q[1])}" r="${n2(r + 4)}" fill="none" stroke="${ink}" stroke-width="3"/>` + text(q[0], q[1] + 5, String(i + 1))
  })
  const { clientWidth: w, clientHeight: h } = renderer.canvas
  placeLabels(labels, { x: 6, y: 6, w: w - 12, h: h - 12 }, 15).forEach((l, i) => { if (l) s += text(l.x, l.y, labels[i].text, l.size) })
  $('over').innerHTML = s
}
function pickAt(x: number, y: number): number {
  const p = t.frames[spec.frame], c = renderer.canvas, k = Math.min(c.clientWidth, c.clientHeight) / 2 / spec.view.extent
  let best = -1, front = -Infinity, near = -1, nd = 12
  for (let i = 0; i < t.n; i++) {
    if (!scene.visible(i, spec.view)) continue
    const q = project([p[3 * i], p[3 * i + 1], p[3 * i + 2]]), d = Math.hypot(q[0] - x, q[1] - y), r = scene.radius(i, spec.view) * k
    if (d <= r) { const z = q[2] + Math.sqrt(r * r - d * d) / k; if (z > front) { front = z; best = i } } else if (d - r < nd) { nd = d - r; near = i }
  }
  return best >= 0 ? best : near
}
function showPick(): void {
  $('pick').hidden = !picked.length
  $('hint').hidden = picked.length > 0
  if (!picked.length) return
  const names = picked.map(name).join(' – ')
  const ok = picked.length > 1
  $('picktext').textContent = ok ? `${names}  ${KIND[kindOf({ label: '', atoms: picked })]} ${fmt(nowOf(picked), picked)}` : `${names}  あと1〜3個選ぶと測れます`
  const full = spec.measurements.length >= MAX_MEASUREMENTS
  input('track').disabled = !ok || full
  $('track').textContent = full ? `最大${MAX_MEASUREMENTS}件` : '追跡する'
  const last = picked[picked.length - 1]
  $('trackheight').hidden = ads.moleculeOf(last) < 0
  $('trackheight').textContent = ads.isTracked(last) ? '高さの追跡をやめる' : 'この分子の高さを追う'
}
function setupView(): void {
  const c = renderer.canvas, ptr = new Map<number, [number, number]>()
  let moved = 0, multi = false
  c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); if (!ptr.size) { moved = 0; multi = false } ptr.set(e.pointerId, [e.offsetX, e.offsetY]); if (ptr.size > 1) multi = true })
  c.addEventListener('pointermove', e => {
    const last = ptr.get(e.pointerId)
    if (!last) return
    const [dx, dy] = [e.offsetX - last[0], e.offsetY - last[1]], v = spec.view
    moved += Math.abs(dx) + Math.abs(dy)
    if (ptr.size === 2) {
      const o = [...ptr].find(([id]) => id !== e.pointerId)![1]
      v.extent = zoom(v.extent * (Math.hypot(last[0] - o[0], last[1] - o[1]) / Math.max(1, Math.hypot(e.offsetX - o[0], e.offsetY - o[1]))))
      pan(dx / 2, dy / 2)
    } else if (e.shiftKey || e.buttons & 2) pan(dx, dy)
    else if (moved > 4) v.rotation = rot(dx * 0.008, dy * 0.008, v.rotation)
    ptr.set(e.pointerId, [e.offsetX, e.offsetY])
    redraw()
  })
  const up = (e: PointerEvent) => {
    const had = ptr.delete(e.pointerId)
    if (had && !ptr.size) {
      if (moved <= 4 && !multi && e.type === 'pointerup' && e.button === 0) {
        const i = pickAt(e.offsetX, e.offsetY)
        if (i >= 0) { picked = picked.includes(i) ? picked.filter(a => a !== i) : [...picked, i].slice(-4); showPick(); redraw() }
      } else changed()
    }
  }
  c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up)
  c.addEventListener('contextmenu', e => e.preventDefault())
  c.addEventListener('wheel', e => { e.preventDefault(); spec.view.extent = zoom(spec.view.extent * Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.003)); redraw(); changed() }, { passive: false })
  c.addEventListener('keydown', e => {
    const r = { ArrowLeft: [-0.1, 0], ArrowRight: [0.1, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] }[e.key]
    if (r) { spec.view.rotation = rot(r[0], r[1], spec.view.rotation); e.preventDefault(); redraw(); changed() }
  })
  const pan = (dx: number, dy: number) => {
    const v = spec.view, k = Math.min(c.clientWidth, c.clientHeight) / 2 / v.extent
    v.center = v.center.map((q, i) => q - (dx / k) * v.rotation[i] + (dy / k) * v.rotation[3 + i])
  }
  const zoom = (x: number) => Math.max(0.5, Math.min(1e5, x))
}

// ---- Plots

function statsOf(m: Measurement): string {
  const k = kindOf(m), q = summary(ser(m.atoms), k)
  return `${KIND[k]} ${m.atoms.map(name).join(' – ')}\n平均 ${fmt(q.mean, m.atoms)}、標準偏差 ${fmt(q.sd, m.atoms)}${k === 'dihedral' && q.sd > 60 ? '。広く分布していて、平均は代表値になりません' : ''}`
}
const listStats = (): void => { document.querySelectorAll('#list .m small').forEach((e, i) => { if (spec.measurements[i]) e.textContent = statsOf(spec.measurements[i]) }) }
function drawList(): void {
  const list = $('list')
  list.replaceChildren(...spec.measurements.map((m, i) => {
    const row = document.createElement('div')
    row.className = 'm'
    row.innerHTML = `<i style="background:var(--s${i})"></i><input maxlength="40" aria-label="名前"><small></small><b></b><button aria-label="削除" title="削除">✕</button>`
    const [inp, sm, del] = [row.querySelector('input')!, row.querySelector('small')!, row.querySelector('button')!]
    inp.value = m.label
    inp.oninput = () => { m.label = inp.value || '?'; drawPlots(); redraw(); changed() }
    sm.textContent = statsOf(m)
    sm.style.whiteSpace = 'pre-line'
    del.onclick = () => { spec.measurements.splice(i, 1); measurementsChanged() }
    return row
  }))
  if (!spec.measurements.length) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = '測定はまだありません。3Dの原子を2個選ぶと距離、3個で角度、4個で二面角を追跡できます。'; list.append(p) }
}
function drawPlots(): void {
  const box = $('strips'), W = box.clientWidth, fs = 13, ms = spec.measurements, one = ms.length > 2 ? 82 : 108, gap = 24
  plots = ms.map((m, i) => strip({ x: 58, y: 8 + i * (one + gap), w: W - 76, h: one }, spec, i, ser(m.atoms), fs, SCREEN, i < ms.length - 1))
  const H = ms.length ? ms.length * (one + gap) + 36 : 0
  box.innerHTML = ms.length ? `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="測定値の時系列">${plots.map(p => p.svg).join('')}<path id="cur" stroke="var(--ink)" stroke-width="1.5"/><g id="curdots"></g></svg>` : ''
  const el = $('map')
  $('stripwrap').hidden = !ms.length
  $('mapwrap').hidden = ms.length < 2
  map = null
  if (ms.length > 1) {
    $('maphelp').textContent = `${ms[0].label} と ${ms[1].label} の組み合わせが、どれだけ現れたかの地図です。\n色が濃いほどよく現れる安定な形、白は一度も現れなかった形です。\n黄色い点が、いま3Dに出ているコマです。`
    const w = Math.min(el.clientWidth, 620), h = w * 0.76
    map = energyMap({ x: 58, y: 8, w: w - 66, h: h - 50 }, spec, ser(ms[0].atoms), ser(ms[1].atoms), fs, PAPER)
    el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" style="width:${w}px" height="${h}" role="img" aria-label="自由エネルギー図。クリックするとその状態のフレームへ移動">${map.svg}<circle id="mapdot" r="6" fill="var(--key)" stroke="#101418" stroke-width="2"/></svg>`
  } else el.innerHTML = ''
  cursor()
}
function cursor(): void {
  const f = spec.frame, ms = spec.measurements
  $('now').textContent = spec.time ? `${+(f * spec.time.perFrame).toPrecision(8)} ${spec.time.unit}` : `${f} / ${t.frames.length - 1}`
  input('seek').value = String(f)
  document.querySelectorAll('#list .m b').forEach((b, i) => { if (ms[i]) b.textContent = fmt(nowOf(ms[i].atoms), ms[i].atoms) })
  if (plots.length) {
    const x = plots[0].x(f * (spec.time?.perFrame ?? 1)), last = plots[plots.length - 1].box
    $('cur')?.setAttribute('d', `M${n2(x)} ${plots[0].box.y}V${last.y + last.h}`)
    const g = $('curdots')
    if (g) g.innerHTML = plots.map((p, i) => { const v = nowOf(ms[i].atoms); return Number.isFinite(v) ? `<circle cx="${n2(x)}" cy="${n2(p.y(v))}" r="5" fill="var(--s${i})" stroke="var(--bg)" stroke-width="2"/>` : '' }).join('')
  }
  if (map) {
    const [x, y] = [nowOf(ms[0].atoms), nowOf(ms[1].atoms)], d = $('mapdot')
    d.setAttribute('visibility', Number.isFinite(x + y) ? 'visible' : 'hidden')
    if (Number.isFinite(x + y)) { d.setAttribute('cx', n2(map.x(x))); d.setAttribute('cy', n2(map.y(y))) }
  }
  if (picked.length > 1) showPick()
  ads.cursor()
}
let wanted = 0, seeking = false
/** Goes to a frame as soon as it is loaded. While one is on its way only the latest wish is kept, so dragging the slider does not pile up work. */
function go(f: number): void {
  wanted = Math.max(0, Math.min(movie.length - 1, Math.round(f)))
  if (movie.has(wanted)) land(wanted)
  else if (!seeking) void seek()
}
async function seek(): Promise<void> {
  seeking = true
  try {
    for (const m = movie; m === movie && !(movie.has(wanted) && spec.frame === wanted);) {
      const f = wanted
      await m.load(f)
      if (m === movie) land(f)
    }
  } catch (e) { $('info').textContent = `コマ ${wanted} を読めません: ${(e as Error).message}`; setPlaying(false) }
  seeking = false
}
function land(f: number): void { spec.frame = f; movie.show(f); void movie.load(f); cursor(); redraw() }
function setupPlots(): void {
  const strips = $('strips')
  const at = (e: PointerEvent) => { const p = plots[0]; if (p) go(((e.clientX - strips.getBoundingClientRect().left - p.box.x) / p.box.w) * (t.frames.length - 1)) }
  strips.addEventListener('pointerdown', e => { setPlaying(false); strips.setPointerCapture(e.pointerId); at(e) })
  strips.addEventListener('pointermove', e => { if (e.buttons) at(e) })
  strips.addEventListener('pointerup', () => changed())
  $('map').addEventListener('click', e => {
    if (!map) return
    const r = $('map').getBoundingClientRect(), [px, py] = [e.clientX - r.left, e.clientY - r.top], ms = spec.measurements
    const [x, y] = [ser(ms[0].atoms), ser(ms[1].atoms)], [px360, py360] = ms.slice(0, 2).map(m => m.atoms.length === 4)
    let best = -1, bd = Infinity
    for (let f = 0; f < x.length; f++) {
      let [dx, dy] = [Math.abs(map.x(x[f]) - px), Math.abs(map.y(y[f]) - py)]
      if (px360) dx = Math.min(dx, map.box.w - dx)
      if (py360) dy = Math.min(dy, map.box.h - dy)
      const d = dx * dx + dy * dy
      if (d < bd) { bd = d; best = f }
    }
    if (best >= 0) { setPlaying(false); go(best); changed() }
  })
}
function setPlaying(on: boolean): void {
  playing = on && t.frames.length > 1
  shownAt = 0
  $('run').textContent = playing ? '停止' : '再生'
  if (!playing) changed()
}

// ---- Figure

let timer = 0
/** Rebuilds the figure and the JSON a moment after the last change, and not while playing. */
function changed(): void { if (!movie) return; clearTimeout(timer); timer = window.setTimeout(() => { if (!playing) void drawFigure() }, 180) }
const rdfKey = () => `${spec.figure.rdf.pair}|${spec.figure.rdf.rmax}`
let job = 0
async function drawFigure(): Promise<void> {
  const mine = ++job
  if (document.activeElement !== $('spec')) $<HTMLTextAreaElement>('spec').value = JSON.stringify(spec, (_, v) => (typeof v === 'number' ? +v.toFixed(5) : v), 1).replace(/\[\s+([^[\]{}]*?)\s+\]/g, (_, s) => `[${s.replace(/\s+/g, ' ')}]`)
  let pre: Rdf | undefined
  const waiting = spec.measurements.map(m => scan(m.atoms)).filter(s => s.known < movie.length)
  if (waiting.length) {
    $('msg').textContent = '全コマの測定が終わると図を作ります。'
    try { await Promise.all(waiting.map(s => s.job)) } catch (e) { $('msg').textContent = `図を作れません: ${(e as Error).message}`; return }
    if (mine !== job) return
    $('msg').textContent = ''
  }
  const frame = spec.frame
  if (!movie.has(frame)) return
  if (spec.figure.panels.includes('rdf')) {
    const k = rdfKey()
    if (!rdfCache.has(k)) {
      try {
        const calc = scanner.ask('rdf', { pair: spec.figure.rdf.pair, opts: { rmax: spec.figure.rdf.rmax } }, p => { if (mine === job) $('msg').textContent = `g(r) を計算中 ${Math.round(p * 100)}%`; else calc.cancel() })
        const g = await calc
        if (mine !== job) return
        rdfCache.set(k, g)
      } catch (e) { if (mine !== job) return; rdfCache.set(k, e as Error) }
      $('msg').textContent = ''
    }
    const r = rdfCache.get(k)!
    if (!(r instanceof Error)) pre = r
  }
  if (spec.adsorption) { await ads.refresh(); if (mine !== job) return }
  try {
    figure = buildFigure(t, spec, { scene, series: spec.measurements.map(m => ser(m.atoms)), rdf: pre, adsorption: ads.result })
    $('fig').innerHTML = figure.svg
    $('fig').className = spec.figure.width < 120 ? 'narrow' : ''
    $('caption').textContent = figure.caption
    $('notes').replaceChildren(...figure.notes.map(n => { const li = document.createElement('li'); li.textContent = JA[n] ?? adsorptionMessage(n); return li }))
  } catch (e) {
    figure = null
    $('fig').replaceChildren(); $('caption').textContent = ''
    const li = document.createElement('li'); li.textContent = /more than \d+ atoms/.test(String(e)) ? '構造図に入る原子が多すぎます。拡大するか、水を隠すか、構造を外してください。' : String((e as Error).message)
    $('notes').replaceChildren(li)
  }
  for (const id of ['svgout', 'pngout', 'svgcopy']) input(id).disabled = !figure
}
const JA: Record<string, string> = {
  'The free-energy map needs two measurements.': '自由エネルギー図には測定が2つ必要です。', 'The distribution needs a measurement.': '分布には測定が必要です。', 'The time series needs a measurement.': '時系列には測定が必要です。',
  'The adsorption panels need an "adsorption" entry in the settings.': '吸着の図には表面が必要です。測定の欄で表面の元素を選んでください。', 'No molecule is adsorbed, so there is no tilt to show.': '吸着した分子がないため、傾きの図は出せません。',
  'g(r) needs a cell that is periodic in three directions.': 'g(r)には3方向に周期的なセルが必要です。この軌跡にはありません。',
}

// ---- Controls

function measurementsChanged(): void { drawList(); drawPlots(); ads.sync(); void ads.refresh(); showPick(); redraw(); changed() }
function syncControls(): void {
  const { view: v, figure: f } = spec
  for (const k of ['style', 'background', 'solvent', 'atomScale'] as const) input(k).value = String(v[k])
  for (const k of ['width', 'fontSize', 'temperature', 'energyUnit'] as const) {
    const el = input(k)
    if (el.tagName === 'SELECT' && ![...el.options].some(o => o.value === String(f[k]))) el.add(new Option(String(f[k]), String(f[k])))
    el.value = String(f[k])
  }
  input('values').checked = v.values
  input('perFrame').value = spec.time ? String(spec.time.perFrame) : ''
  document.querySelectorAll<HTMLInputElement>('#panels input').forEach(c => { c.checked = f.panels.includes(c.value as PanelKind) })
  const els = [...new Set(t.symbols)]
  for (const [i, id] of ['rdfA', 'rdfB'].entries()) { input(id).replaceChildren(...els.map(e => new Option(e, e))); input(id).value = f.rdf.pair[i] }
  $('rdfbox').hidden = !f.panels.includes('rdf')
  $('solventbox').hidden = !scene.water.includes(1)
  $('view').classList.toggle('dark', v.background === 'dark')
  input('seek').max = String(t.frames.length - 1)
}
function setupControls(): void {
  $('panels').insertAdjacentHTML('beforeend', (Object.keys(PANEL_NAMES) as PanelKind[]).map(k => `<label><input type="checkbox" value="${k}" id="p-${k}">${PANEL_NAMES[k]}</label>`).join(''))
  const after = () => { syncControls(); redraw(); changed() }
  for (const k of ['style', 'background', 'solvent', 'atomScale'] as const) input(k).addEventListener('input', () => { (spec.view as any)[k] = k === 'atomScale' ? +input(k).value : input(k).value; after() })
  for (const k of ['width', 'fontSize', 'temperature', 'energyUnit'] as const) input(k).addEventListener('change', () => {
    const v = k === 'energyUnit' ? input(k).value : +input(k).value
    if (k === 'temperature' && !((v as number) >= 1 && (v as number) <= 1e5)) return syncControls()
    ;(spec.figure as any)[k] = v; drawPlots(); after()
  })
  input('values').addEventListener('change', () => { spec.view.values = input('values').checked; after() })
  input('perFrame').addEventListener('change', () => { const v = +input('perFrame').value; if (v > 0) spec.time = { perFrame: v, unit: spec.time?.unit ?? 'ps' }; else delete spec.time; drawPlots(); ads.sync(); ads.draw(); after() })
  $('panels').addEventListener('change', () => { spec.figure.panels = [...document.querySelectorAll<HTMLInputElement>('#panels input:checked')].map(c => c.value as PanelKind); after() })
  for (const id of ['rdfA', 'rdfB']) input(id).addEventListener('change', () => { spec.figure.rdf.pair = [input('rdfA').value, input('rdfB').value]; after() })
  $('run').onclick = () => setPlaying(!playing)
  input('seek').addEventListener('input', () => { setPlaying(false); go(+input('seek').value) })
  $('track').onclick = () => {
    if (picked.length < 2 || spec.measurements.length >= MAX_MEASUREMENTS) return
    const used = new Set(spec.measurements.map(m => m.label)), stem = { 2: 'd', 3: 'θ', 4: 'ω' }[picked.length]!
    let label = stem
    for (let i = 2; used.has(label); i++) label = stem + i
    spec.measurements.push({ label, atoms: picked }); picked = []; measurementsChanged()
  }
  $('trackheight').onclick = () => { const a = picked[picked.length - 1]; picked = []; ads.toggle(a); showPick(); redraw(); changed() }
  $('clear').onclick = () => { picked = []; showPick(); redraw() }
  $('fit').onclick = () => { Object.assign(spec.view, fit(t, i => scene.visible(i, spec.view) && !(scene.water[i] && spec.view.solvent === 'thin'), spec.frame)); redraw(); changed() }
  addEventListener('keydown', e => {
    if (/^(INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY)$/.test((e.target as Element).tagName)) return
    if (e.key === ' ') { e.preventDefault(); setPlaying(!playing) } else if (e.key === 'Escape') $('clear').click(); else if (e.key === 'Enter') $('track').click()
    else if (e.key === ',' || e.key === '.') { setPlaying(false); go(spec.frame + (e.key === '.' ? 1 : -1)) }
  })
  input('file').addEventListener('change', () => { const f = [...(input('file').files ?? [])]; if (f.length) void openFiles(f); input('file').value = '' })
  for (const n of ['dragover', 'dragleave', 'drop'] as const) addEventListener(n, e => { e.preventDefault(); $('view').classList.toggle('drop', n === 'dragover'); if (n === 'drop' && e.dataTransfer?.files.length) void openFiles([...e.dataTransfer.files]) })
  input('sample').append(...SAMPLES.map(s => new Option(`例: ${s.name}`, s.id)))
  input('sample').addEventListener('change', () => void openSample(input('sample').value))
  const say = (s: string) => { $('msg').textContent = s }
  $('svgout').onclick = async () => { if (figure) say(await save('dihedra-figure.svg', new Blob([figure.svg], { type: 'image/svg+xml' }))) }
  $('pngout').onclick = async () => { if (figure) try { say(await save('dihedra-figure.png', await toPng(figure.svg, figure.widthMm, figure.heightMm, 600))) } catch (e) { say((e as Error).message) } }
  const copy = (text: string, out: (s: string) => void) => navigator.clipboard.writeText(text).then(() => out('コピーしました。'), () => out('コピーできませんでした。'))
  $('svgcopy').onclick = () => { if (figure) void copy(figure.svg, say) }
  $('speccopy').onclick = () => void copy($<HTMLTextAreaElement>('spec').value, s => { $('specmsg').textContent = s })
  $('apply').onclick = () => {
    void setSpec(() => JSON.parse($<HTMLTextAreaElement>('spec').value)).then(() => { $('specmsg').textContent = '反映しました。' }, e => { $('specmsg').textContent = `反映できません: ${(e as Error).message}` })
  }
  $('bench').onclick = () => void bench()
}

// ---- Loading

let opening = 0, firstRotation: number[] = []
/** Opens files in the workers, and shows them once the first picture is ready. False when another file was opened meanwhile. */
async function open(files: { name: string; blob: Blob }[], specs: object[], label: string): Promise<boolean | { needsTopology: string }> {
  const mine = ++opening
  const o = await reader.ask('open', { files }, p => { if (mine === opening) $('info').textContent = `${label || '例'} のコマを数えています ${Math.round(p * 100)}%` })
  if (mine !== opening) return false
  if ('needsTopology' in o) return o
  // Passes over the old file would only delay this one.
  for (const s of seriesCache.values()) s.job.cancel()
  const [next] = await Promise.all([Movie.start(reader, helpers, o), scanner.ask('open', { files })])
  if (mine !== opening) return false
  let sp: Spec | null = null, raw: any = {}
  for (const s of specs) { try { sp = normalizeSpec(s, next.t); raw = s; break } catch (e) { if (s === specs.at(-1)) throw e } }
  await next.load(sp!.frame)
  if (mine !== opening) return false
  movie = next; t = next.t; scene = next.scene; spec = sp!; wanted = spec.frame; picked = []
  movie.show(spec.frame)
  seriesCache.clear(); rdfCache.clear(); $('scan').textContent = ''; setPlaying(false)
  const slab = scene.metal.includes(1)
  // A surface is seen from the side, with the normal upwards, as in most papers.
  if (slab && !raw.view?.rotation) spec.view.rotation = rot(0.35, 0.12, [1, 0, 0, 0, 0, 1, 0, -1, 0])
  if (!raw.view?.extent) Object.assign(spec.view, fit(t, !slab && scene.water.includes(1) && scene.water.includes(0) ? i => !scene.water[i] : undefined))
  firstRotation = spec.view.rotation
  renderer.setScene(scene)
  renderer.depth = fit(t).extent * 2 + 20
  $('info').textContent = `${label ? label + '、' : ''}${t.n.toLocaleString()} 原子、${movie.length.toLocaleString()} コマ` + (t.warnings.length ? `。注意: ${t.warnings.map(w => (WARN[w] ?? w).replace(/[。.]$/, '')).join('。')}` : '')
  ads.open(raw)
  syncControls(); measurementsChanged()
  void drawFigure()
  return true
}
const WARN: Record<string, string> = {
  'Elements were guessed from the atom names.': '元素は原子名から推定しました。',
  'The dump gives atom types but no elements. Open it together with the LAMMPS data file, or write the dump with an element column.': 'このdumpには元素がありません。LAMMPSのdataファイルと一緒に開くと色と結合が付きます。',
}
/** Replaces the spec after the same checks as a file gets, and once its frame is loaded. */
async function setSpec(raw: () => unknown): Promise<void> {
  const m = movie, next = normalizeSpec(raw(), t)
  await m.load(next.frame)
  if (m !== movie) return
  spec = next; wanted = spec.frame; movie.show(spec.frame); picked = []; syncControls(); measurementsChanged()
}
async function openSample(id: string, restore?: object): Promise<void> {
  const s = SAMPLES.find(x => x.id === id) ?? SAMPLES[0]
  try {
    const r = await fetch(s.file)
    if (!r.ok) throw new Error(`${s.file}: ${r.status}`)
    if ((await open([{ name: s.file, blob: await r.blob() }], restore ? [restore, s.spec] : [s.spec], '')) !== true) return
    sampleId = s.id; input('sample').value = s.id; lone = null
    $('about').textContent = s.id === 'co2-graphene' ? '例の軌跡は、この試作のためにOpenMMで計算した本物のMDです (二層グラフェンの両面にCO2 120分子、300 K NVT、5 ps間隔)。力場は CO2 が TraPPE、炭素が Steele のLennard-JonesとOPLS-AAです。すべての分子を気相に置いて始めたので、はじめの部分は平衡ではなく吸着の途中です。温度と量は図の作りやすさで選んだもので、実験との比較はしていません。'
      : s.id === 'ala2' ? '例の軌跡は、この試作のためにOpenMMで計算した本物のMDです (Amber14、OBC2陰溶媒、300 K、1 ps間隔)。長さが足りないので、自由エネルギーの値は収束していません。'
      : '例の軌跡は、この試作のためにOpenMMで計算した本物のMDです (Amber14、TIP3P-FB水、PME、300 K NVT、1 ps間隔)。長さが足りないので、二面角の分布は収束していません。'
  } catch (e) { $('info').textContent = `例を読み込めませんでした: ${(e as Error).message}` }
}
/** A trajectory that still waits for the file that names its atoms. */
let lone: File | null = null
async function openFiles(files: File[]): Promise<void> {
  const info = $('info'), all = lone && files.length === 1 ? [lone, files[0]] : files, label = all.map(f => f.name).join(' + ')
  try {
    info.textContent = `${label} を読み込み中`
    const t0 = performance.now(), r = await open(all.map(f => ({ name: f.name, blob: f })), [{}], label)
    if (r === false) return
    if (r !== true) {
      lone = all[0]
      info.textContent = `${r.needsTopology} には座標しか入っていません。続けて、原子の名前が分かるファイル (gro、pdb、psf、xyz、LAMMPSのdata) を開いてください。`
      return
    }
    lone = null
    sampleId = ''; input('sample').selectedIndex = -1; $('about').textContent = ''
    const size = all.reduce((a, f) => a + f.size, 0)
    if (size > 5e6) info.textContent += `。${(size / 1e6).toFixed(0)} MB を ${((performance.now() - t0) / 1000).toFixed(1)} 秒で表示`
  } catch (e) { lone = null; info.textContent = `${label} を開けません: ${(e as Error).message}` }
}

// ---- Speed test

async function bench(): Promise<object[]> {
  const btn = input('bench'), body = $('result').querySelector('tbody')!, rows: object[] = []
  setPlaying(false); btn.disabled = true; body.replaceChildren(); $('result').hidden = false
  $('gpu').textContent = `${renderer.gpu}、${renderer.canvas.width} × ${renderer.canvas.height} 画素`
  try {
    for (const m of [15, 26, 47, 70]) {
      await new Promise(r => setTimeout(r, 30))
      const w = waterBox(m, 14), s = new Scene(w), v = { ...spec.view, ...fit(w), rotation: rot(0.6, 0.4), solvent: 'show' as const, atomScale: 1 }
      renderer.setScene(s); renderer.depth = v.extent * 2
      const ms: number[] = []
      // The first frames compile and allocate. Every frame is new, so nothing comes from a cache.
      for (let f = 0; f < w.frames.length; f++) { const d = renderer.time(f, v); if (f > 2) ms.push(d); await new Promise(r => setTimeout(r)) }
      ms.sort((a, b) => a - b)
      const [mid, max] = [ms[ms.length >> 1], ms[ms.length - 1]], bonds = s.bonds(0).length > 0
      rows.push({ atoms: w.n, medianMs: +mid.toFixed(2), maxMs: +max.toFixed(2), bonds })
      const tr = body.insertRow()
      for (const c of [w.n.toLocaleString(), `${mid.toFixed(1)} ms`, `${max.toFixed(1)} ms`, `${Math.round(1000 / mid)} コマ/秒`, bonds ? 'あり' : 'なし']) tr.insertCell().textContent = c
    }
  } finally { renderer.setScene(scene); renderer.depth = fit(t).extent * 2 + 20; btn.disabled = false; redraw() }
  return rows
}

function loop(): void {
  const tick = (now: number) => {
    if (t) {
      const dt = 1000 / +input('speed').value
      if (playing && !shownAt) shownAt = now
      if (playing) {
        // Beyond the 60 pictures per second that a screen shows, playback skips frames. When reading cannot keep up, it slows down and skips none.
        const step = Math.max(1, Math.round(1000 / 60 / dt)), next = (spec.frame + step) % movie.length
        if (now - shownAt >= dt * step - 1 && movie.has(next)) { shownAt = now; wanted = next; land(next) }
        movie.ahead(spec.frame, step)
      }
      if (dirty) { dirty = false; renderer.draw(spec.frame, spec.view); overlay() }
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

try {
  renderer = new Renderer($<HTMLCanvasElement>('gl'))
  ads = new AdsorptionView({
    spec: () => spec, t: () => t, ask: scanner, go, stop: () => setPlaying(false), changed, redraw,
    found(side, raw) {
      if (!raw.figure?.panels) spec.figure.panels = normalizeSpec({ ...spec, figure: { ...spec.figure, panels: undefined } }, t).figure.panels
      // The normal may point along any cell direction, so this corrects the first guess, unless the view was turned already.
      if (!raw.view?.rotation && spec.view.rotation === firstRotation) spec.view.rotation = rot(0.35, 0.12, side)
      syncControls(); redraw(); changed()
    },
  })
  setupView(); setupPlots(); setupControls(); prepareSave(); loop()
  let width = 0
  new ResizeObserver(() => { redraw(); const w = $('side').clientWidth; if (t && w !== width) { width = w; drawPlots(); ads.draw() } }).observe($('view'))
  const start = (d?: { sampleId?: string; spec?: object }) => void openSample(d?.sampleId || 'ala2', d?.spec)
  const hot = window.claude?.hot
  hot?.snapshot(() => (sampleId ? { sampleId, spec } : {}))
  if (hot?.ready) hot.ready(start); else start(hot?.data)
  // For scripts and AI agents: read the state, change it with the same checks as the JSON box, and run the speed test.
  Object.assign(window, { dihedra: { get spec() { return spec }, set spec(s: unknown) { void setSpec(() => s) }, setSpec: (s: unknown) => setSpec(() => s), get movie() { return movie }, openFiles, get figure() { return figure }, bench } })
} catch (e) { $('info').textContent = `起動できません: ${(e as Error).message}` }
