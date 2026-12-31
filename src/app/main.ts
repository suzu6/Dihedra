import type { Measurement, Trajectory } from '../core/types.ts'
import { chain, kindOf, value } from '../core/measure.ts'
import { minImage } from '../core/cell.ts'
import type { Rdf } from '../core/rdf.ts'
import { average, digitsFor, type Average } from '../core/stats.ts'
import { unitOfProperty, type PropertyId } from '../core/properties.ts'
import { backdrop, fit, MAX_MEASUREMENTS, MAX_PROPERTIES, normalizeSpec, type PanelKind, type Spec } from '../spec.ts'
import { Scene } from '../figure/scene.ts'
import { buildFigure, energyMap, extraMargin, propertyStrip, strip, type Figure } from '../figure/figure.ts'
import { formatValue } from '../figure/labels.ts'
import { esc, n2, PAPER, type Plot, type Theme } from '../figure/svg.ts'
import { Renderer } from '../viewer/renderer.ts'
import { firstView, overlaySvg, pickAt, rot } from '../viewer/view.ts'
import { gestures } from '../viewer/gestures.ts'
import { Movie } from '../viewer/movie.ts'
import { Remote, remoteSource, type Job } from '../viewer/remote.ts'
import { serve, type Requests } from '../viewer/serve.ts'
import { AdsorptionView, adsorptionMessage } from './adsorption.ts'
import { Span } from './span.ts'
import { waterBox } from './bench.ts'
import { prepareSave, save, toPng } from './export.ts'

const $ = <T extends Element = HTMLElement>(id: string): T => document.getElementById(id) as unknown as T
const input = (id: string) => $<HTMLInputElement & HTMLSelectElement>(id)
const SCREEN: Theme = { ink: 'var(--ink)', muted: 'var(--mute)', axis: 'var(--mute)', grid: 'var(--rule)', surface: 'var(--bg)', series: ['var(--s0)', 'var(--s1)', 'var(--s2)', 'var(--s3)'] }
const PANEL_NAMES: Record<PanelKind, string> = { structure: '構造', timeseries: '時系列', distribution: '分布', fes: '自由エネルギー図', rdf: '動径分布関数 g(r)', heights: '吸着: 高さの時間変化', coverage: '吸着: 吸着数', profile: '吸着: 高さごとの密度', tilt: '吸着: 傾き', properties: '密度やずれなどの時系列' }
const PROPERTY: Record<string, string> = { density: '密度', volume: 'セルの体積', rmsd: 'ずれ (RMSD)' }
const propertyName = (id: PropertyId) => PROPERTY[id] ?? id.slice(5)
const KIND = { distance: '距離', angle: '角度', dihedral: '二面角' }

const SAMPLES: { id: string; name: string; file: string; spec: object }[] = [
  { id: 'ala2', name: 'アラニンジペプチド', file: 'examples/ala2.dtrj', spec: { time: { perFrame: 1, unit: 'ps' }, measurements: [{ label: 'φ', atoms: [4, 6, 8, 14] }, { label: 'ψ', atoms: [6, 8, 14, 16] }], view: { rotation: rot(-0.5, 0.35), extent: 5 } } },
  { id: 'co2-graphene', name: 'グラフェンに吸着するCO2', file: 'examples/co2-graphene.dtrj', spec: { frame: 200, time: { perFrame: 5, unit: 'ps' }, average: { start: 60, stop: 301 }, adsorption: { track: [896] }, view: { rotation: [1, 0, 0, 0, 0, 1, 0, -1, 0], extent: 20 } } },
  { id: 'box', name: '密度が落ち着くまでの水', file: 'examples/box.dtrj', spec: { time: { perFrame: 0.5, unit: 'ps' }, properties: ['density', 'rmsd', 'file:energy'], view: { rotation: rot(-0.5, 0.35), solvent: 'show' }, figure: { panels: ['structure', 'properties'] } } },
  { id: 'cu-co', name: '段差のある銅に吸着するCO', file: 'examples/cu-co.dtrj', spec: { frame: 500, time: { perFrame: 0.04, unit: 'ps' }, adsorption: { species: 'CO', sides: 'top', start: 375, track: [446, 452] }, view: { rotation: [0, 1, 0, 0, 0, 1, 1, 0, 0], extent: 17 } } },
  { id: 'ala2-water', name: 'アラニンジペプチド 水中', file: 'examples/ala2-water.dtrj', spec: { time: { perFrame: 1, unit: 'ps' }, measurements: [{ label: 'φ', atoms: [4, 6, 8, 14] }, { label: 'ψ', atoms: [6, 8, 14, 16] }], view: { rotation: rot(-0.5, 0.35), solvent: 'thin' }, figure: { panels: ['structure', 'timeseries', 'distribution', 'rdf'] } } },
]

let t: Trajectory, scene: Scene, spec: Spec
let picked: number[] = []
let playing = false
/** When the last frame was shown while playing, or 0 to start counting at the next tick. */
let shownAt = 0
let sampleId = ''
/** Shows only the molecule and its playback. The plots and the figure are not drawn meanwhile. */
let only = false
let renderer: Renderer
let ads: AdsorptionView
let span: Span
/** What this file offers without choosing atoms. Null until it is known. */
let offer: Requests['properties']['answer'] | null = null
let figure: Figure | null = null
/** The plots against time, with the value that each shows at the present frame. */
let plots: (Plot & { now(): number; color: string })[] = []
let left = 58
let map: ReturnType<typeof energyMap> | null = null
let movie: Movie
/** Reads the file for the screen, for the passes over all frames, and finds bonds. The page itself only draws. */
const remote = () => new Remote(() => new Worker('worker.js', { type: 'module' }), serve)
const reader = remote(), scanner = remote()
const helpers = Array.from({ length: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 3)) }, remote)
/** Values of a measurement at every frame. NaN where they are not known yet. */
type Series = { v: Float64Array; known: number; job: Job<null> }
const seriesCache = new Map<string, Series>()
const rdfCache = new Map<string, Rdf | Error>()
const ser = (atoms: number[]): Float64Array => scan(atoms).v
const prop = (id: PropertyId): Series => scan(id)
/** Four atoms or fewer are a measurement, and a name is a property. */
function scan(what: number[] | PropertyId): Series {
  const k = String(what), old = seriesCache.get(k)
  if (old) return old
  // Measurements that are asked for together share one pass over the file.
  batch ??= startBatch()
  const b = batch, { got } = b, at = typeof what === 'string' ? b.names.push(what) - 1 : b.lists.push(what) - 1
  const s: Series = { v: new Float64Array(movie.length).fill(NaN), known: 0, job: batch.job }
  got.push((from, values) => { const v = values[typeof what === 'string' ? b.lists.length + at : at]; s.v.set(v, from); s.known = from + v.length })
  seriesCache.set(k, s)
  return s
}
/** The value on screen, which is known before the pass over all frames has reached it. */
const nowOf = (atoms: number[]): number => value(chain(t.frames[spec.frame], atoms, minImage(t.cells[spec.frame])))
type Batch = { lists: number[][]; names: PropertyId[]; got: ((from: number, values: Float64Array[]) => void)[]; job: Job<null> }
let batch: Batch | null = null
function startBatch(): Batch {
  const b = { lists: [], names: [], got: [] } as unknown as Batch, m = movie
  let ask: Job<null> | undefined
  b.job = Promise.resolve().then(() => {
    batch = null
    return (ask = scanner.ask('series', { measurements: b.lists.map(atoms => ({ label: '', atoms })), properties: b.names }, p => { for (const g of b.got) g(p.from, p.values); if (m === movie) scanned() }))
  }) as Job<null>
  b.job.cancel = () => ask?.cancel()
  b.job.catch(e => { if (m === movie) $('scan').textContent = `読み取りに失敗: ${(e as Error).message}` })
  return b
}
let scanTimer = 0
/** Shows the values found so far, a few times per second. */
function scanned(): void {
  const all = [...spec.measurements.map(m => scan(m.atoms).known), ...(offer ? spec.properties ?? [] : []).map(p => prop(p).known)], least = Math.min(movie.length, ...all)
  $('scan').textContent = least < movie.length ? `全コマを測定中 ${Math.floor((least / movie.length) * 100)}%` : ''
  scanTimer ||= window.setTimeout(() => { scanTimer = 0; listStats(); drawPlots() }, least < movie.length ? 400 : 0)
}
const name = (i: number) => (t.names?.[i] ?? t.symbols[i]) + `(${i})`
const fmt = (v: number, atoms: number[]) => formatValue(v, kindOf({ label: '', atoms })) || '–'

// ---- 3D view

let dirty = true
const redraw = () => { dirty = true }
function overlay(): void {
  $('over').innerHTML = overlaySvg(renderer.canvas, scene, spec.frame, spec.view, spec.measurements, picked, ads.marks())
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
  const c = renderer.canvas
  gestures(c, {
    view: () => spec?.view, changed: redraw, done: changed,
    tap(x, y) {
      const i = pickAt(c, scene, spec.frame, spec.view, x, y)
      if (i >= 0) { picked = picked.includes(i) ? picked.filter(a => a !== i) : [...picked, i].slice(-4); showPick(); redraw() }
    },
  })
}

// ---- Plots

/** The part of a series that the averages use. */
const chosen = (v: Float64Array): Float64Array => (spec.average ? v.subarray(spec.average.start, spec.average.stop) : v)
const complete = (s: Series): boolean => s.known >= movie.length
/** A value that never changes needs no plot, such as the volume of a run at constant volume. */
function still({ v, known }: Series): boolean {
  let [lo, hi] = [Infinity, -Infinity]
  for (let i = 0; i < known; i++) { if (v[i] < lo) lo = v[i]; if (v[i] > hi) hi = v[i] }
  return hi - lo <= 1e-9 * Math.max(Math.abs(hi), Math.abs(lo))
}
/** Mean, error and spread, and below them what speaks against using them. Nothing here ever says that a run is good. */
function statsText(s: Series, kind: 'distance' | 'angle' | 'dihedral' | 'scalar', unit: string): { text: string; doubt: string } {
  const q: Average = average(chosen(s.v), kind), u = unit === '°' ? unit : unit && ` ${unit}`, base = kind === 'distance' ? 2 : kind === 'scalar' ? digitsFor(q.sd) : 1
  if (!q.n) return { text: complete(s) ? 'この区間では値がありません' : '', doubt: '' }
  const d = q.error ? digitsFor(q.error) : base, f = (v: number, k: number) => v.toFixed(k).replace(/^-(?=.*[1-9])/, '−').replace(/^-/, '')
  const text = `平均 ${f(q.mean, d)}${q.error === null ? '' : ` ± ${f(q.error, d)}`}${u}、標準偏差 ${f(q.sd, Math.max(base, d))}${u}`
  if (!complete(s)) return { text, doubt: '' }
  if (q.why === 'broad') return { text, doubt: '広く分布していて、平均は代表値になりません。' }
  const per = spec.time?.perFrame ?? 1, unitOfTime = spec.time?.unit ?? 'コマ'
  if (q.start) return { text, doubt: `区間のはじめ ${+(q.start.n * per).toPrecision(6)} ${unitOfTime}は、その後より平均で ${f(Math.abs(q.start.by), digitsFor(q.start.error))}${u} ${q.start.by > 0 ? '高い' : '低い'}値です。まだ落ち着いていない部分が入っています。` }
  const e = q.drifts ? digitsFor(q.driftError!) : 0
  return { text, doubt: q.drifts ? `この区間でも${q.drift! > 0 ? '増え' : '減り'}続けています (初めから終わりまでに ${f(Math.abs(q.drift!), e)} ± ${f(q.driftError!, e)}${u})。` : q.why === 'correlated' ? '誤差を見積もれません。まだ落ち着いていないか、区間が短すぎます。' : '' }
}
type Row = { series(): Series; kind: 'distance' | 'angle' | 'dihedral' | 'scalar'; unit: string; what: string; now(): string }
let rows: Row[] = []
function describe(e: Element, r: Row): void {
  const s = r.series(), fixed = r.kind === 'scalar' && complete(s) && still(s), { text, doubt } = fixed ? { text: '全コマで一定です', doubt: '' } : statsText(s, r.kind, r.unit)
  e.textContent = [r.what, text].filter(Boolean).join('\n')
  if (doubt) { const w = document.createElement('em'); w.textContent = doubt; e.append(w) }
}
const listStats = (): void => { document.querySelectorAll('#list .m small').forEach((e, i) => { if (rows[i]) describe(e, rows[i]) }) }
const aboutProperty = (id: PropertyId): string => {
  const b = offer?.body
  if (id !== 'rmsd' || !b) return id.startsWith('file:') ? 'ファイルに書かれた値(単位もファイルのまま)' : ''
  return `最初のコマとの差。${b.endless ? '表面・固体' : 'いちばん大きな分子'} ${b.formula} の ${b.atoms.toLocaleString()} 原子${b.endless ? '、全体の移動を除く' : '、移動と回転を除く。水素は数えない'}`
}
function drawList(): void {
  const list = $('list'), ps = offer ? spec.properties ?? [] : []
  rows = [
    ...spec.measurements.map((m): Row => { const k = kindOf(m); return { series: () => scan(m.atoms), kind: k, unit: k === 'distance' ? 'Å' : '°', what: `${KIND[k]} ${m.atoms.map(name).join(' – ')}`, now: () => fmt(nowOf(m.atoms), m.atoms) } }),
    ...ps.map((id): Row => ({ series: () => prop(id), kind: 'scalar', unit: unitOfProperty(id), what: aboutProperty(id), now: () => { const v = prop(id).v, x = v[spec.frame]; return Number.isFinite(x) ? x.toFixed(Math.min(4, digitsFor(average(v, 'scalar').sd))).replace('-', '−') : '–' } })),
  ]
  list.replaceChildren(...rows.map((r, i) => {
    const row = document.createElement('div'), m = spec.measurements[i]
    row.className = 'm'
    row.innerHTML = `<i style="background:var(--${m ? `s${i}` : 'mute'})"></i>${m ? '<input maxlength="40" aria-label="名前">' : '<span class="plain"></span>'}<small></small><b></b><button aria-label="削除" title="削除">✕</button>`
    const sm = row.querySelector('small')!
    if (m) { const inp = row.querySelector('input')!; inp.value = m.label; inp.oninput = () => { m.label = inp.value || '?'; drawPlots(); redraw(); changed() } }
    else row.querySelector('.plain')!.textContent = propertyName(ps[i - spec.measurements.length])
    describe(sm, r)
    sm.style.whiteSpace = 'pre-line'
    row.querySelector('button')!.onclick = () => { if (m) spec.measurements.splice(i, 1); else spec.properties!.splice(i - spec.measurements.length, 1); measurementsChanged() }
    return row
  }))
  if (!spec.measurements.length) { const p = document.createElement('p'); p.className = 'empty'; p.textContent = '3Dの原子を2個選ぶと距離、3個で角度、4個で二面角を追跡できます。'; list.append(p) }
  const more = offer?.available.filter(id => !ps.includes(id)) ?? []
  if (more.length && ps.length < MAX_PROPERTIES) {
    const add = document.createElement('select')
    add.id = 'addprop'; add.setAttribute('aria-label', '時系列を足す')
    add.append(new Option('＋ この軌跡から分かる値を足す', ''), ...more.map(id => new Option(propertyName(id), id)))
    add.onchange = () => { spec.properties = [...ps, add.value as PropertyId]; measurementsChanged() }
    list.append(add)
  }
}
function drawPlots(): void {
  if (only) { plots = []; map = null; cursor(); return }
  const box = $('strips'), W = box.clientWidth, fs = 13, ms = spec.measurements, ps = (offer ? spec.properties ?? [] : []).filter(id => !still(prop(id))), count = ms.length + ps.length, one = count > 2 ? 82 : 108, gap = 24
  // All time axes on the page have the same ends, so that a moment is at the same place in each.
  const before = left, right = ads.shows() ? 56 : 18
  const extra = extraMargin(ps.map(id => prop(id).v), one, fs)
  left = 58 + (extra ? Math.ceil(fs * extra) + 6 : 0)
  if (left !== before) ads.draw()
  const at = (i: number) => ({ x: left, y: 8 + i * (one + gap), w: W - left - right, h: one })
  plots = [
    ...ms.map((m, i) => ({ ...strip(at(i), spec, i, ser(m.atoms), fs, SCREEN, i < count - 1), now: () => nowOf(m.atoms), color: `var(--s${i})` })),
    ...ps.map((id, k) => ({ ...propertyStrip(at(ms.length + k), spec, id, prop(id).v, fs, SCREEN, ms.length + k < count - 1), now: () => prop(id).v[spec.frame], color: 'var(--mute)' })),
  ]
  const H = count ? count * (one + gap) + 36 : 0
  box.innerHTML = count ? `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="時系列。押すとその時刻の構造へ移動">${plots.map(p => p.svg).join('')}<path id="cur" stroke="var(--ink)" stroke-width="1.5"/><g id="curdots"></g></svg>` : ''
  const el = $('map')
  $('stripwrap').hidden = movie.length < 4
  span.place(left, W - left - right); span.draw()
  $('mapwrap').hidden = ms.length < 2
  map = null
  if (ms.length > 1) {
    $('maphelp').textContent = `${ms[0].label} と ${ms[1].label} の組み合わせが、どれだけ現れたかの地図です。\n色が濃いほどよく現れる安定な形、白は一度も現れなかった形です。\n黄色い点が、いま3Dに出ているコマです。${spec.average ? '\n平均に使う区間のコマだけで描いています。' : ''}`
    const w = Math.min(el.clientWidth, 620), h = w * 0.76
    map = energyMap({ x: 58, y: 8, w: w - 66, h: h - 50 }, spec, chosen(ser(ms[0].atoms)), chosen(ser(ms[1].atoms)), fs, PAPER)
    el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" style="width:${w}px" height="${h}" role="img" aria-label="自由エネルギー図。クリックするとその状態のフレームへ移動">${map.svg}<circle id="mapdot" r="6" fill="var(--key)" stroke="#101418" stroke-width="2"/></svg>`
  } else el.innerHTML = ''
  cursor()
}
/** The averaged frames changed. While they are being dragged only the grey bands follow, and everything that is computed waits. */
function spanChanged(settled: boolean): void {
  if (!settled) {
    const a = spec.average, bands = document.querySelectorAll('#strips .band')
    if (!a || bands.length !== plots.length) { drawPlots(); return }
    const per = spec.time?.perFrame ?? 1
    bands.forEach((e, i) => { const x0 = plots[i].x(a.start * per), x1 = plots[i].x((a.stop - 1) * per); e.setAttribute('x', n2(x0)); e.setAttribute('width', n2(Math.max(0.5, x1 - x0))) })
    return
  }
  listStats(); drawPlots(); void ads.refresh(); changed()
}
function cursor(): void {
  const f = spec.frame, ms = spec.measurements
  $('now').textContent = spec.time ? `${+(f * spec.time.perFrame).toPrecision(8)} ${spec.time.unit}` : `${f} / ${t.frames.length - 1}`
  input('seek').value = String(f)
  document.querySelectorAll('#list .m b').forEach((b, i) => { if (rows[i]) b.textContent = rows[i].now() })
  if (plots.length) {
    const x = plots[0].x(f * (spec.time?.perFrame ?? 1)), last = plots[plots.length - 1].box
    $('cur')?.setAttribute('d', `M${n2(x)} ${plots[0].box.y}V${last.y + last.h}`)
    const g = $('curdots')
    if (g) g.innerHTML = plots.map(p => { const v = p.now(); return Number.isFinite(v) ? `<circle cx="${n2(x)}" cy="${n2(p.y(v))}" r="5" fill="${p.color}" stroke="var(--bg)" stroke-width="2"/>` : '' }).join('')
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
    for (let f = spec.average?.start ?? 0; f < (spec.average?.stop ?? x.length); f++) {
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
const rdfKey = () => `${spec.figure.rdf.pair}|${spec.figure.rdf.rmax}|${spec.average?.start}|${spec.average?.stop}`
let job = 0
async function drawFigure(): Promise<void> {
  if (only) return
  const mine = ++job
  if (document.activeElement !== $('spec')) $<HTMLTextAreaElement>('spec').value = JSON.stringify(spec, (_, v) => (typeof v === 'number' ? +v.toFixed(5) : v), 1).replace(/\[\s+([^[\]{}]*?)\s+\]/g, (_, s) => `[${s.replace(/\s+/g, ' ')}]`)
  let pre: Rdf | undefined
  const extra = offer && spec.figure.panels.includes('properties') ? (spec.properties ?? []).map(prop) : []
  const waiting = [...spec.measurements.map(m => scan(m.atoms)), ...extra].filter(s => s.known < movie.length)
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
        const calc = scanner.ask('rdf', { pair: spec.figure.rdf.pair, opts: { rmax: spec.figure.rdf.rmax, ...spec.average } }, p => { if (mine === job) $('msg').textContent = `g(r) を計算中 ${Math.round(p * 100)}%`; else calc.cancel() })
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
    figure = buildFigure(t, spec, { scene, series: spec.measurements.map(m => ser(m.atoms)), rdf: pre, adsorption: ads.result, properties: extra.map(s => s.v) })
    $('fig').innerHTML = figure.svg
    $('fig').className = spec.figure.width < 120 ? 'narrow' : ''
    $('caption').textContent = figure.caption
    $('notes').replaceChildren(...figure.notes.map(n => { const li = document.createElement('li'); li.textContent = JA[n] ?? driftMessage(n) ?? adsorptionMessage(n); return li }))
  } catch (e) {
    figure = null
    $('fig').replaceChildren(); $('caption').textContent = ''
    const li = document.createElement('li'); li.textContent = /more than \d+ atoms/.test(String(e)) ? '構造図に入る原子が多すぎます。拡大するか、水を隠すか、構造を外してください。' : String((e as Error).message)
    $('notes').replaceChildren(li)
  }
  for (const id of ['svgout', 'pngout', 'svgcopy']) input(id).disabled = !figure
}
const driftMessage = (n: string): string | null => {
  const k = /^(.*) (?:still drifts within|has not settled at the start of) the averaged frames: /.exec(n)
  return k && `${{ Density: '密度', 'Cell volume': 'セルの体積', RMSD: 'ずれ (RMSD)' }[k[1]] ?? k[1]} は、平均に使う区間の中で${n.includes('drifts') ? '変わり続けています' : 'はじめだけ違う値です'}。くわしくは測定の欄にあります。`
}
const JA: Record<string, string> = {
  'The panel "properties" needs a list of them in the settings.': '密度やずれなどの図に入れる値がありません。測定の欄で足してください。',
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
  $('view').classList.toggle('dark', backdrop(v).dark)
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
  $('only').onclick = () => { setOnly(true); address() }
  $('full').onclick = () => { setOnly(false); address() }
  $('lookopen').onclick = () => $('lookopen').setAttribute('aria-expanded', String(document.body.classList.toggle('looking')))
  $('fit').onclick = () => { Object.assign(spec.view, fit(t, i => scene.visible(i, spec.view) && !(scene.water[i] && spec.view.solvent === 'thin'), spec.frame)); redraw(); changed() }
  addEventListener('keydown', e => {
    if (/^(INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY)$/.test((e.target as Element).tagName)) return
    if (e.key === ' ') { e.preventDefault(); setPlaying(!playing) } else if (e.key === 'Escape') $('clear').click(); else if (e.key === 'Enter') $('track').click()
    else if (e.key === ',' || e.key === '.') { setPlaying(false); go(spec.frame + (e.key === '.' ? 1 : -1)) }
  })
  input('file').addEventListener('change', () => { const f = [...(input('file').files ?? [])]; if (f.length) void openFiles(f); input('file').value = '' })
  for (const n of ['dragover', 'dragleave', 'drop'] as const) addEventListener(n, e => { e.preventDefault(); $('view').classList.toggle('drop', n === 'dragover'); if (n === 'drop' && e.dataTransfer?.files.length) void openFiles([...e.dataTransfer.files]) })
  input('sample').append(...SAMPLES.map(s => new Option(`例: ${s.name}`, s.id)))
  input('sample').addEventListener('change', () => void openSample(input('sample').value).then(address))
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

// ---- Only the molecule

function setOnly(on: boolean): void {
  if (on === only) return
  only = on
  document.body.classList.toggle('only', on)
  scrollTo(0, 0)
  redraw()
  if (!on && t) { drawPlots(); ads.draw(); changed() }
}
/** The address names an example, "3d" for only the molecule, or both: #co2-graphene-3d. */
function fromAddress(): { id: string; only: boolean } {
  const h = location.hash.slice(1)
  return { id: h.replace(/-?3d$/, ''), only: /(^|-)3d$/.test(h) }
}
/** Keeps the address in step, so that it can be shared. Not inside a host page, whose address is not that of this file. */
function address(): void {
  if (window.claude || !sampleId) return
  history.replaceState(null, '', `#${sampleId}${only ? '-3d' : ''}`)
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
  const [next] = await Promise.all([remoteSource(reader, helpers, o).then(s => Movie.start(s)), scanner.ask('open', { files })])
  if (mine !== opening) return false
  let sp: Spec | null = null, raw: any = {}
  for (const s of specs) { try { sp = normalizeSpec(s, next.t); raw = s; break } catch (e) { if (s === specs.at(-1)) throw e } }
  await next.load(sp!.frame)
  if (mine !== opening) return false
  movie = next; t = next.t; scene = next.scene; spec = sp!; wanted = spec.frame; picked = []
  movie.show(spec.frame)
  seriesCache.clear(); rdfCache.clear(); $('scan').textContent = ''; setPlaying(false)
  Object.assign(spec.view, firstView(scene, raw.view))
  firstRotation = spec.view.rotation
  renderer.setScene(scene)
  renderer.depth = fit(t).extent * 2 + 20
  $('info').textContent = `${label ? label + '、' : ''}${t.n.toLocaleString()} 原子、${movie.length.toLocaleString()} コマ` + (t.warnings.length ? `。注意: ${t.warnings.map(w => (WARN[w] ?? w).replace(/[。.]$/, '')).join('。')}` : '')
  ads.open(raw)
  offer = null
  const m = movie
  scanner.ask('properties', null).then(o => {
    if (m !== movie) return
    offer = o
    // What a restored setting asks for and this file lacks is left out.
    spec.properties = raw.properties ? (spec.properties ?? []).filter(p => o.available.includes(p)) : o.usual
    if (!raw.time && !spec.time && o.time?.first === 0) { spec.time = { perFrame: o.time.perFrame, unit: 'ps' }; syncControls() }
    measurementsChanged()
  }, () => {})
  document.body.classList.add('ready')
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
  const m = movie, next = normalizeSpec(raw(), t), none = offer && next.properties?.find(p => !offer!.available.includes(p))
  if (none) throw new Error(`この軌跡に ${none} はありません。使えるのは ${offer!.available.join(', ') || 'ありません'} です。`)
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
    $('about').textContent = s.id === 'box' ? '例の軌跡は、この試作のためにOpenMMで計算した本物のMDです (アラニンジペプチドと水、Amber14、TIP3P-FB、300 K、1 bar NPT、0.5 ps間隔)。分子どうしをわざと離した状態から始めたので、はじめは密度が低く、落ち着いていく途中です。'
      : s.id === 'co2-graphene' ? '例の軌跡は、この試作のためにOpenMMで計算した本物のMDです (二層グラフェンの両面にCO2 120分子、300 K NVT、5 ps間隔)。力場は CO2 が TraPPE、炭素が Steele のLennard-JonesとOPLS-AAです。すべての分子を気相に置いて始めたので、はじめの部分は平衡ではなく吸着の途中です。温度と量は図の作りやすさで選んだもので、実験との比較はしていません。'
      : s.id === 'cu-co' ? '例の軌跡は、機械学習ポテンシャル MACE-MP-0a small で計算したMDです (段差のあるCu(111)にCO 20分子、300 K、20 ps、40 fs間隔)。すべてのCOを気相に置いて始めたので、全体が吸着の途中で、平衡ではありません。このモデルはCOを強く吸着させすぎるので、吸着量、離れる頻度、付く場所の割合は、実際の値として使えません。分散力の補正はなく、実験との比較もしていません。'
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
    spec: () => spec, t: () => t, ask: scanner, go, stop: () => setPlaying(false), changed, redraw, left: () => left, toggled: () => drawPlots(),
    found(side, raw) {
      if (!raw.figure?.panels) spec.figure.panels = normalizeSpec({ ...spec, figure: { ...spec.figure, panels: undefined } }, t).figure.panels
      // The normal may point along any cell direction, so this corrects the first guess, unless the view was turned already.
      if (!raw.view?.rotation && spec.view.rotation === firstRotation) spec.view.rotation = rot(0.35, 0.12, side)
      syncControls(); redraw(); changed()
    },
  })
  span = new Span({ spec: () => spec, length: () => movie.length, changed: spanChanged })
  setupView(); setupPlots(); setupControls(); prepareSave(); loop()
  let width = 0
  new ResizeObserver(() => { redraw(); const w = $('side').clientWidth; if (t && w !== width) { width = w; drawPlots(); ads.draw() } }).observe($('view'))
  const start = (d?: { sampleId?: string; spec?: object; only?: boolean }) => { const a = fromAddress(); setOnly(d?.only ?? a.only); void openSample(d?.sampleId || a.id || 'ala2', d?.spec) }
  addEventListener('hashchange', () => { const a = fromAddress(); setOnly(a.only); if (a.id && a.id !== sampleId) void openSample(a.id) })
  const hot = window.claude?.hot
  hot?.snapshot(() => (sampleId ? { sampleId, spec, only } : { only }))
  if (hot?.ready) hot.ready(start); else start(hot?.data)
  // For scripts and AI agents: read the state, change it with the same checks as the JSON box, and run the speed test.
  Object.assign(window, { dihedra: { get spec() { return spec }, set spec(s: unknown) { void setSpec(() => s) }, setSpec: (s: unknown) => setSpec(() => s), get movie() { return movie }, openFiles, get figure() { return figure }, bench } })
} catch (e) { $('info').textContent = `起動できません: ${(e as Error).message}` }
