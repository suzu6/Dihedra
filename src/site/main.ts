import type { Trajectory } from '../core/types.ts'
import { unpackTrajectory } from '../core/parse.ts'
import { chain, kindOf, series, value } from '../core/measure.ts'
import { minImage } from '../core/cell.ts'
import { adsorbed, adsorptionOf, planAdsorption, type Adsorbed, type Plan } from '../core/adsorption.ts'
import { MAX_MEASUREMENTS, MAX_TRACKS, normalizeSpec, type PanelKind, type Spec } from '../spec.ts'
import { buildFigure, energyMap, strip, timeAxis, type Figure } from '../figure/figure.ts'
import { coveragePlot, densityPlot, heightMap, tiltPlot, trackColor } from '../figure/adsorption.ts'
import { formatValue } from '../figure/labels.ts'
import { Scene } from '../figure/scene.ts'
import { esc, n2, PAPER, type Plot, type Theme } from '../figure/svg.ts'
import { prepareSave, save, toPng } from '../app/export.ts'
import { platinumWater, platinumWaterBonds } from '../app/bench.ts'
import { rot } from '../viewer/view.ts'
import { Stage } from './stage.ts'

const $ = <T extends Element = HTMLElement>(id: string): T => document.getElementById(id) as unknown as T
const SCREEN: Theme = { ink: 'var(--ink)', muted: 'var(--mute)', axis: 'var(--mute)', grid: 'var(--rule)', surface: 'var(--bg)', series: ['var(--s0)', 'var(--s1)', 'var(--s2)', 'var(--s3)'] }
const KIND = { distance: '距離', angle: '角度', dihedral: '二面角' }
const svg = (w: number, h: number, name: string, body: string) => `<svg viewBox="0 0 ${n2(w)} ${n2(h)}" height="${n2(h)}" role="img" aria-label="${name}" font-family="inherit">${body}</svg>`
async function load(file: string): Promise<Trajectory> {
  const r = await fetch(file)
  if (!r.ok) throw new Error(`${file}: ${r.status}`)
  return unpackTrajectory(new Uint8Array(await r.arrayBuffer()))
}
/** Calls `go` with a place along the time axis while a plot is pressed. */
function scrub(el: HTMLElement, plot: () => Plot | undefined, go: (share: number) => void): void {
  const at = (e: PointerEvent) => { const p = plot(); if (p) go((e.clientX - el.getBoundingClientRect().left - p.box.x) / p.box.w) }
  el.addEventListener('pointerdown', e => { el.setPointerCapture(e.pointerId); at(e) })
  el.addEventListener('pointermove', e => { if (e.buttons) at(e) })
}
/** Runs one part of the page. If it fails, says so in its place and leaves the others alone. */
async function part(id: string, f: () => Promise<void>): Promise<void> {
  try { await f() } catch (e) { console.error(e); const p = document.createElement('p'); p.className = 'empty'; p.textContent = `この例を表示できません: ${(e as Error).message}`; $(id).replaceChildren(p) }
}

// ---- Tracking, and the figure made from it

await part('ala', async () => {
  const t = await load('examples/ala2.dtrj'), scene = new Scene(t)
  const PRESETS: Record<string, { label: string; atoms: number[] }[]> = {
    rama: [{ label: 'φ', atoms: [4, 6, 8, 14] }, { label: 'ψ', atoms: [6, 8, 14, 16] }],
    hbond: [{ label: 'O…H', atoms: [5, 17] }],
    angle: [{ label: 'N–Cα–C', atoms: [6, 8, 14] }],
  }
  // One journal column, which stays readable on a phone.
  const NARROW = { width: 85, panels: ['structure', 'timeseries', 'fes'] satisfies PanelKind[] }
  let spec: Spec = normalizeSpec({ frame: 0, time: { perFrame: 1, unit: 'ps' }, measurements: PRESETS.rama, view: { rotation: rot(-0.5, 0.35), extent: 4.4 }, ...(innerWidth < 700 ? { figure: NARROW } : {}) }, t)
  let vs: Float64Array[] = [], picked: number[] = [], plots: Plot[] = [], map: Plot | null = null, figure: Figure | null = null
  const nowOf = (atoms: number[]) => value(chain(t.frames[stage.frame], atoms, minImage(t.cells[stage.frame])))
  const show = (atoms: number[]) => formatValue(nowOf(atoms), kindOf({ label: '', atoms })) || '–'
  const name = (i: number) => `${t.names![i]}(${i})`
  const stage = new Stage($('ala'), {
    name: 'アラニンジペプチド', speeds: [1, 2, 5, 10, 30, 60], speed: 5, time: f => `${f} ps`,
    lines: () => spec.measurements, picked: () => picked,
    onPick: i => { picked = picked.includes(i) ? picked.filter(a => a !== i) : [...picked, i].slice(-4); pick() },
    onFrame: () => cursor(), onStop: () => changed(),
  })
  function pick(): void {
    const full = spec.measurements.length >= MAX_MEASUREMENTS
    $('picktext').textContent = !picked.length ? '原子を2個選ぶと距離、3個で角度、4個で二面角です。' : picked.length < 2 ? `${name(picked[0])} を選びました。あと1〜3個選んでください。` : `${picked.map(name).join(' – ')}  ${KIND[kindOf({ label: '', atoms: picked })]} ${show(picked)}${full ? `。追跡は${MAX_MEASUREMENTS}件までです。` : ''}`
    $('add').hidden = picked.length < 2 || full; $('clear').hidden = !picked.length
    stage.redraw()
  }
  function cursor(): void {
    const ms = spec.measurements
    document.querySelectorAll('#legend b').forEach((b, i) => { if (ms[i]) b.textContent = show(ms[i].atoms) })
    if (plots.length) {
      const x = n2(plots[0].x(stage.frame)), b = plots.at(-1)!.box
      $('cur').setAttribute('d', `M${x} ${plots[0].box.y}V${b.y + b.h}`)
    }
    if (map) { $('dot').setAttribute('cx', n2(map.x(nowOf(ms[0].atoms)))); $('dot').setAttribute('cy', n2(map.y(nowOf(ms[1].atoms)))) }
    if (picked.length > 1) pick()
  }
  function draw(): void {
    const ms = spec.measurements, W = $('strips').clientWidth, h = 96, gap = 22
    const s: Spec = { ...spec, time: { perFrame: 1, unit: 'ps' } }
    $('legend').replaceChildren(...ms.map((m, i) => {
      const d = document.createElement('div')
      d.innerHTML = `<i style="background:var(--s${i})"></i><span><strong></strong> <small></small></span><b></b><button aria-label="削除">✕</button>`
      d.querySelector('strong')!.textContent = m.label
      d.querySelector('small')!.textContent = `${KIND[kindOf(m)]} ${m.atoms.map(name).join(' – ')}`
      d.querySelector('button')!.onclick = () => { spec.measurements.splice(i, 1); measured() }
      return d
    }))
    plots = ms.map((_, i) => strip({ x: 58, y: 10 + i * (h + gap), w: W - 76, h }, s, i, vs[i], 13, SCREEN, i < ms.length - 1))
    $('strips').innerHTML = ms.length ? svg(W, ms.length * (h + gap) + 34, '測定値の時系列', plots.map(p => p.svg).join('') + '<path id="cur" stroke="var(--ink)" stroke-width="1.5"/>') : '<p class="empty">測定はありません。左の分子で原子を選んでください。</p>'
    map = null
    $('mapbox').hidden = ms.length < 2
    if (ms.length > 1) {
      $('mapname').innerHTML = `${esc(ms[0].label)} と ${esc(ms[1].label)} の自由エネルギー <small>色が濃いほど安定</small>`
      const w = Math.min($('map').clientWidth, 560), H = Math.min(w * 0.72, 400)
      map = energyMap({ x: 58, y: 8, w: w - 66, h: H - 50 }, spec, vs[0], vs[1], 13, PAPER)
      $('map').innerHTML = svg(w, H, '自由エネルギー図。押すとその状態の時刻へ', map.svg + '<circle id="dot" r="6" fill="var(--key)" stroke="#101418" stroke-width="2"/>')
    }
    cursor()
  }
  const measured = () => { vs = spec.measurements.map(m => series(t, m)); draw(); pick(); changed() }
  // The figure follows what is on screen, but not every frame of playback.
  let timer = 0
  const changed = () => { clearTimeout(timer); timer = window.setTimeout(() => paper(), 150) }
  function paper(fromText = false): void {
    spec.frame = stage.frame
    if (!fromText) { $<HTMLTextAreaElement>('spec').value = JSON.stringify(spec, (_, v) => (typeof v === 'number' ? +v.toFixed(4) : v), 1).replace(/\[\s+([^[\]{}]*?)\s+\]/g, (_, s) => `[${s.replace(/\s+/g, ' ')}]`); say('') }
    figure = buildFigure(t, spec, { scene, series: vs })
    $('fig').innerHTML = figure.svg
    ;($('fig').firstElementChild as SVGElement).style.maxWidth = `${spec.figure.width * 5.4}px`
    $('caption').textContent = figure.caption + figure.notes.map(n => ` ${n}`).join('')
    const on: Record<string, boolean> = { w85: spec.figure.width === 85, w178: spec.figure.width === 178, flat: spec.view.style === 'flat', soft: spec.view.style === 'soft', kcal: spec.figure.energyUnit === 'kcal/mol', kj: spec.figure.energyUnit === 'kJ/mol' }
    document.querySelectorAll<HTMLElement>('#looks button').forEach(b => b.setAttribute('aria-pressed', String(on[b.dataset.l!])))
  }
  const say = (bad: string) => { $('specmsg').textContent = bad; $('specmsg').className = bad ? 'bad' : '' }
  let typing = 0
  $('spec').addEventListener('input', () => {
    // Nothing else may rewrite the text from here on.
    stage.play(false); clearTimeout(timer); clearTimeout(typing)
    typing = window.setTimeout(() => {
      let next: Spec
      try { next = normalizeSpec(JSON.parse($<HTMLTextAreaElement>('spec').value), t) } catch (e) { say(`まだ反映していません: ${(e as Error).message}`); return }
      // The plots belong to the old measurements until draw() below.
      plots = []; map = null; spec = next; stage.view = spec.view; picked = []; vs = spec.measurements.map(m => series(t, m))
      stage.go(spec.frame); draw(); pick(); clearTimeout(timer); paper(true); say('')
    }, 350)
  })
  $('looks').addEventListener('click', e => {
    const k = (e.target as HTMLElement).dataset.l
    if (!k) return
    if (k === 'w85') Object.assign(spec.figure, structuredClone(NARROW))
    if (k === 'w178') { spec.figure.width = 178; spec.figure.panels = ['structure', 'timeseries', 'distribution', 'fes'] }
    if (k === 'flat' || k === 'soft') spec.view.style = k
    if (k === 'kcal' || k === 'kj') { spec.figure.energyUnit = k === 'kj' ? 'kJ/mol' : 'kcal/mol'; draw() }
    stage.redraw(); paper()
  })
  $('presets').addEventListener('click', e => { const p = PRESETS[(e.target as HTMLElement).dataset.p ?? '']; if (p) { spec.measurements = structuredClone(p); picked = []; measured() } })
  $('add').onclick = () => {
    const stem = { 2: 'd', 3: 'θ', 4: 'ω' }[picked.length]!, used = new Set(spec.measurements.map(m => m.label))
    let label = stem
    for (let i = 2; used.has(label); i++) label = stem + i
    spec.measurements.push({ label, atoms: picked }); picked = []; measured()
  }
  $('clear').onclick = () => { picked = []; pick() }
  scrub($('strips'), () => plots[0], s => { stage.play(false); stage.go(s * (t.frames.length - 1)); changed() })
  $('map').addEventListener('click', e => {
    if (!map) return
    const el = $('map').firstElementChild!.getBoundingClientRect(), [x, y] = [e.clientX - el.left, e.clientY - el.top]
    let best = 0, near = Infinity
    vs[0].forEach((v, f) => { const d = Math.hypot(map!.x(v) - x, map!.y(vs[1][f]) - y); if (d < near) { near = d; best = f } })
    stage.play(false); stage.go(best); changed()
  })
  const out = (s: string) => { $('msg').textContent = s }
  prepareSave()
  $('svgout').onclick = async () => { if (figure) out(await save('dihedra-figure.svg', new Blob([figure.svg], { type: 'image/svg+xml' }))) }
  $('pngout').onclick = async () => { if (figure) try { out(await save('dihedra-figure.png', await toPng(figure.svg, figure.widthMm, figure.heightMm, 600))) } catch (e) { out((e as Error).message) } }
  $('svgcopy').onclick = () => { if (figure) navigator.clipboard.writeText(figure.svg).then(() => out('コピーしました。'), () => out('コピーできませんでした。')) }
  stage.open(t, spec.view, 0, scene)
  measured(); paper()
  let width = 0
  new ResizeObserver(() => { const w = $('strips').clientWidth; if (w !== width) { width = w; draw() } }).observe($('strips'))
  stage.autoplay()
})

// ---- Molecules on a surface

await part('co2', async () => {
  const t = await load('examples/co2-graphene.dtrj'), per = 5
  const spec = normalizeSpec({ frame: 200, time: { perFrame: per, unit: 'ps' }, adsorption: { start: 60, track: [896] }, view: { rotation: [1, 0, 0, 0, 0, 1, 0, -1, 0], extent: 20 } }, t), o = spec.adsorption!
  const plan: Plan = planAdsorption(t, t.frames[0], t.cells[0], o)
  let q: Adsorbed, plots: Plot[] = []
  const atomsOf = (a: number) => { const m = plan.moleculeOf[a]; return plan.atoms.subarray(plan.start[m], plan.start[m + 1]) }
  const stage = new Stage($('co2'), {
    name: 'グラフェンの上のCO2', speeds: [1, 2, 5, 10, 30, 60], speed: 10, time: f => `${f * per} ps`,
    rings: () => o.track.map((a, i) => ({ atoms: atomsOf(a), color: trackColor(PAPER, i) })),
    onPick: a => {
      const m = plan.moleculeOf[a]
      if (m < 0) return
      o.track = o.track.some(b => plan.moleculeOf[b] === m) ? o.track.filter(b => plan.moleculeOf[b] !== m) : [...o.track, a].slice(-MAX_TRACKS)
      draw()
    },
    onFrame: () => cursor(),
  })
  function cursor(): void {
    if (!plots.length) return
    const [p, c] = plots, x = n2(c.x(stage.frame * per))
    $('adscur').setAttribute('d', `M${x} ${p.box.y}V${p.box.y + p.box.h}M${x} ${c.box.y}V${c.box.y + c.box.h}`)
    $('adsnow').textContent = `${q.count[stage.frame]} 個が吸着`
  }
  function draw(): void {
    const a = adsorptionOf(t, o, plan), W = $('heights').clientWidth, D = $('density').clientWidth, w = W - 114, ax = timeAxis(spec, a.frames), box = { x: 58, y: 14, w: D - 74, h: 140 }
    q = adsorbed(a, o.cutoff)
    plots = [heightMap({ x: 58, y: 10, w, h: 210 }, a, q, ax, 13, PAPER, true), coveragePlot({ x: 58, y: 242, w, h: 90 }, a, q, ax, 13, PAPER)]
    $('heights').innerHTML = svg(W, 376, '高さの分布と吸着数の時間変化', plots.map(p => p.svg).join('') + '<path id="adscur" stroke="#101418" stroke-width="1.5"/>')
    $('density').innerHTML = svg(D, 200, '高さごとの密度', densityPlot(box, a, q, 13, PAPER).svg)
    if (q.tilt) $('tilt').innerHTML = svg(D, 200, '吸着した分子の傾き', tiltPlot(box, a, q, 13, PAPER).svg)
    $('adshelp').textContent = `高さ ${q.cutoff.toFixed(1)} Å より近い分子を数えます(密度の山の終わりから自動で決定)。平均は ${q.mean.toFixed(1)} 個、しきい値を±0.5 Å動かすと ${q.range.map(v => v.toFixed(1)).join('〜')} 個です。`
    cursor()
  }
  stage.open(t, spec.view, spec.frame)
  draw()
  let width = $('heights').clientWidth
  new ResizeObserver(() => { const w = $('heights').clientWidth; if (w !== width) { width = w; draw() } }).observe($('heights'))
  scrub($('heights'), () => plots[0], s => { stage.play(false); stage.go(s * (t.frames.length - 1)) })
  stage.autoplay()
})

// ---- Many atoms

await part('big', async () => {
  const man = (n: number) => `${+(n / 1e4).toFixed(n < 1e5 ? 1 : 0)}万`
  const SIZES = [{ m: 32, layers: 6 }, { m: 60, layers: 7 }, { m: 110, layers: 9 }, { m: 190, layers: 12 }].map(s => ({ ...s, n: 4 * s.m ** 2 + 3 * Math.floor((s.m * 2.77) / 3.1) ** 2 * s.layers }))
  $('mac').innerHTML = [[73000, 60], [310000, 59], [1220000, 37]].map(([n, f]) => `<div><span>${man(n)}原子</span><i style="width:${(f / 60) * 100}%"></i><b>${f} コマ/秒</b></div>`).join('')
  let now = 0
  const stage = new Stage($('big'), { name: '白金表面の上の水', speeds: [2, 5, 10, 30, 60], speed: 10, onRate: r => { $('rate').textContent = `${Math.round(r)} コマ/秒`; $('ratehelp').textContent = `${now.toLocaleString()} 原子。「速さ」で選んだ値が上限です。60にすると限界を測れます。` } })
  $('sizes').innerHTML = SIZES.map((s, i) => `<button data-i="${i}">${man(s.n)}原子</button>`).join('')
  const open = async (i: number, play: () => void) => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('#sizes button')]
    stage.play(false)
    for (const b of buttons) b.disabled = true
    $('rate').textContent = '準備中'; $('ratehelp').textContent = `${SIZES[i].n.toLocaleString()} 原子の座標を作り、結合を探しています。`
    // Two frames, so that the message is on screen before the page is busy.
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    try {
      const { m, layers } = SIZES[i], t = platinumWater(m, layers, 8), bonds = platinumWaterBonds(t), scene = new Scene(t, bonds)
      // The molecules move as rigid bodies, so the bonds are the same in every frame.
      scene.keep = Infinity
      for (let f = 1; f < t.frames.length; f++) scene.setBonds(f, bonds)
      const L = m * 2.77, v = normalizeSpec({ view: { rotation: rot(0.5, 0.3, [1, 0, 0, 0, 0, 1, 0, -1, 0]), center: [L / 2, L / 2, 6 + layers * 1.5], extent: L * 0.68, solvent: 'show' } }, t).view
      now = t.n
      stage.open(t, v, 0, scene)
      buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)))
      $('rate').textContent = '–'; $('ratehelp').textContent = `${t.n.toLocaleString()} 原子。再生すると測ります。`
      play()
    } catch (e) { $('rate').textContent = '開けません'; $('ratehelp').textContent = (e as Error).message }
    for (const b of buttons) b.disabled = false
  }
  $('sizes').addEventListener('click', e => { const i = (e.target as HTMLElement).dataset.i; if (i) void open(+i, () => stage.play(true)) })
  // The smallest one is made when the reader gets near it.
  const near = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { near.disconnect(); void open(0, () => stage.autoplay()) } }, { rootMargin: '300px' })
  near.observe($('big'))
})
