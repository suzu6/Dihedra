import type { Trajectory } from '../core/types.ts'
import { ADSORPTION_PANELS, type PanelKind, type Spec } from '../spec.ts'
import { kindOf, series, unitOf } from '../core/measure.ts'
import { density, ENERGY_UNITS, freeEnergy, rangeOf, summary } from '../core/stats.ts'
import { rdf, type Rdf } from '../core/rdf.ts'
import { adsorbed, adsorptionOf, type Adsorption } from '../core/adsorption.ts'
import { axes, dots, esc, line, n2, niceStep, PAPER, RAMP, ticks, type Axis, type Box, type Plot, type Theme } from './svg.ts'
import { Scene } from './scene.ts'
import { snapshot, type Mark } from './snapshot.ts'
import { adsorptionCaption, coveragePlot, densityPlot, heightMap, tiltPlot, trackColor } from './adsorption.ts'

const MM = 72 / 25.4
/**
 * atomLimit: atoms the structure panel may draw. The default keeps an SVG small enough to open and edit.
 * cursor: mark the frame of the structure in the plots against time, for animations.
 */
export type Precomputed = { scene?: Scene; series?: Float64Array[]; rdf?: Rdf; adsorption?: Adsorption | Error; atomLimit?: number; cursor?: boolean }
export type Figure = { svg: string; widthMm: number; heightMm: number; caption: string; notes: string[] }

export const DIHEDRAL_BINS = 72
/** A raised −1 and the closing bracket. The character ⁻ is missing from Arial-like fonts and would show as a box. */
const inverse = (fs: number) => `<tspan dy="${n2(-fs * 0.35)}" font-size="${n2(fs * 0.7)}">−1</tspan><tspan dy="${n2(fs * 0.35)}">)</tspan>`
const binsFor = (n: number) => Math.max(12, Math.min(80, Math.round(2 * Math.cbrt(n))))

export function timeAxis(s: Spec, frames: number): Axis & { per: number } {
  const per = s.time?.perFrame ?? 1
  return { lo: 0, hi: Math.max(1, frames - 1) * per, title: s.time ? `Time (${esc(s.time.unit)})` : 'Frame', per }
}
/** One strip of a time series. Dihedrals are dots, because a line would draw false jumps from −180° to 180°. */
export function strip(b: Box, s: Spec, i: number, v: Float64Array, fs: number, th: Theme, hideX: boolean): Plot {
  const m = s.measurements[i], kind = kindOf(m), ax = timeAxis(s, v.length), [lo, hi] = rangeOf(kind, v)
  const p = axes(b, { ...ax, hideLabels: hideX }, { lo, hi, title: `${esc(m.label)} (${unitOf(kind)})`, ...(kind === 'dihedral' ? { ticks: b.h > fs * 9 ? [-180, -90, 0, 90, 180] : [-180, 0, 180] } : { ticks: ticks(lo, hi, Math.max(2, Math.floor(b.h / (fs * 2.6)))) }) }, fs, th)
  const q = { ...p, x: (f: number) => p.x(f * ax.per) }
  return { ...p, svg: (kind === 'dihedral' ? dots(q, v, th.series[i], v.length > 2000 ? fs * 0.14 : fs * 0.2) : line(q, v, th.series[i], fs * 0.09)) + p.svg }
}
export function distribution(b: Box, s: Spec, ids: number[], vs: Float64Array[], fs: number, th: Theme): Plot {
  const kind = kindOf(s.measurements[ids[0]]), per = kind === 'dihedral'
  const r = rangeOf(kind, ...ids.map(i => vs[i]))
  const bins = per ? DIHEDRAL_BINS : binsFor(vs[0].length)
  const ds = ids.map(i => density(vs[i], r, bins, per))
  const top = Math.max(...ds.map(d => d.reduce((a, c) => Math.max(a, c), 0))) * (ids.length > 1 ? 1.22 : 1.08) || 1
  const name = ids.length > 1 ? { distance: 'Distance', angle: 'Angle', dihedral: 'Dihedral' }[kind] : esc(s.measurements[ids[0]].label)
  const p = axes(b, { lo: r[0], hi: r[1], title: `${name} (${unitOf(kind)})`, degrees: per }, { lo: 0, hi: top, title: `Density (${kind === 'distance' ? 'Å' : 'deg'}${inverse(fs)}` }, fs, th)
  const w = (r[1] - r[0]) / bins
  let g = ''
  ids.forEach((i, j) => {
    let d = `M${n2(p.x(r[0]))} ${n2(p.y(0))}`
    ds[j].forEach((v, k) => { d += `V${n2(p.y(v))}H${n2(p.x(r[0] + (k + 1) * w))}` })
    g += `<path d="${d}V${n2(p.y(0))}" fill="${th.series[i]}" fill-opacity=".14" stroke="${th.series[i]}" stroke-width="${n2(fs * 0.12)}" stroke-linejoin="round"/>`
  })
  if (ids.length > 1) {
    let x = b.x + fs * 0.6
    for (const i of ids) { const l = s.measurements[i].label; g += `<rect x="${n2(x)}" y="${n2(b.y)}" width="${n2(fs * 0.8)}" height="${n2(fs * 0.8)}" fill="${th.series[i]}"/><text x="${n2(x + fs * 1.1)}" y="${n2(b.y + fs * 0.75)}" font-size="${fs}" fill="${th.ink}">${esc(l)}</text>`; x += fs * (2.4 + l.length * 0.62) }
  }
  return { ...p, svg: g + p.svg }
}
export function energyMap(b: Box, s: Spec, x: Float64Array, y: Float64Array, fs: number, th: Theme): Plot & { rx: number[]; ry: number[] } {
  const [mx, my] = s.measurements, [kx, ky] = [kindOf(mx), kindOf(my)]
  const [px, py] = [kx === 'dihedral', ky === 'dihedral']
  const [rx, ry] = [rangeOf(kx, x), rangeOf(ky, y)]
  const N = Math.min(72, Math.max(24, Math.round(Math.sqrt(x.length))))
  const n = N % 2 ? N + 1 : N
  const u = ENERGY_UNITS[s.figure.energyUnit]
  const F = freeEnergy(x, y, rx, ry, n, n, s.figure.temperature, px, py).map(v => v * u)
  const max = F.reduce((a, v) => (v > a ? v : a), 0) || 1
  const step = niceStep(max, 8), levels = Math.floor(max / step) + 1
  const color = (l: number) => RAMP[Math.round((1 - l / Math.max(1, levels - 1)) * (RAMP.length - 1))]
  const bar = fs * 4.2, a = { ...b, w: b.w - bar, h: Math.min(b.h, (b.w - bar) * 1.15) }
  const p = axes(a, { lo: rx[0], hi: rx[1], title: `${esc(mx.label)} (${unitOf(kx)})`, degrees: px }, { lo: ry[0], hi: ry[1], title: `${esc(my.label)} (${unitOf(ky)})`, degrees: py }, fs, th, true)
  const [cw, ch] = [a.w / n, a.h / n]
  const paths: string[] = Array(levels).fill('')
  for (let j = 0; j < n; j++) for (let i = 0; i < n; ) {
    const l = Math.floor(F[j * n + i] / step)
    let e = i + 1
    while (e < n && Math.floor(F[j * n + e] / step) === l) e++
    // Cells overlap by a hair, or viewers show white seams between them.
    if (l >= 0) paths[l] += `M${n2(a.x + i * cw)} ${n2(a.y + a.h - (j + 1) * ch - 0.05)}H${n2(a.x + e * cw + 0.05)}v${n2(ch + 0.1)}H${n2(a.x + i * cw)}z`
    i = e
  }
  let g = paths.map((d, l) => (d ? `<path d="${d}" fill="${color(l)}"/>` : '')).join('')
  const X = a.x + a.w + fs * 0.8, bh = a.h / levels
  for (let l = 0; l < levels; l++) g += `<rect x="${n2(X)}" y="${n2(a.y + a.h - (l + 1) * bh)}" width="${n2(fs * 0.8)}" height="${n2(bh + 0.05)}" fill="${color(l)}"/>`
  const every = Math.max(1, Math.ceil((levels * fs * 1.3) / a.h))
  const dec = step % 1 ? 1 : 0
  for (let l = 0; l <= levels; l += every) g += `<text x="${n2(X + fs * 1.1)}" y="${n2(a.y + a.h - l * bh + fs * 0.35)}" font-size="${fs}" fill="${th.ink}">${(l * step).toFixed(step < 0.1 ? 2 : dec)}</text>`
  const TX = X + fs * 3.3, TY = a.y + a.h / 2
  g += `<text x="${n2(TX)}" y="${n2(TY)}" font-size="${fs}" fill="${th.ink}" text-anchor="middle" transform="rotate(-90 ${n2(TX)} ${n2(TY)})">Free energy (${s.figure.energyUnit})</text>`
  return { ...p, svg: g + p.svg, rx, ry }
}
export function rdfPlot(b: Box, r: Rdf, pair: [string, string], fs: number, th: Theme): Plot {
  const top = r.g.reduce((a, c) => Math.max(a, c), 1.2) * 1.08
  const p = axes(b, { lo: 0, hi: r.rmax, title: '<tspan font-style="italic">r</tspan> (Å)' }, { lo: 0, hi: top, title: `<tspan font-style="italic">g</tspan>(<tspan font-style="italic">r</tspan>) ${esc(pair[0])}–${esc(pair[1])}` }, fs, th)
  const dr = r.r[1] - r.r[0]
  return { ...p, svg: `<path d="M${n2(b.x)} ${n2(p.y(1))}h${n2(b.w)}" stroke="${th.muted}" stroke-width=".5" stroke-dasharray="3 2"/>` + line({ ...p, x: k => p.x((k + 0.5) * dr) }, r.g, th.series[0], fs * 0.17) + p.svg }
}

/** Lays out the panels that the data allows and returns one self-contained SVG in printed size. */
export function buildFigure(t: Trajectory, s: Spec, pre: Precomputed = {}, th: Theme = PAPER): Figure {
  const { figure: f, measurements: ms } = s, fs = f.fontSize, W = f.width * MM
  const vs = pre.series ?? ms.map(m => series(t, m))
  const notes: string[] = [], caption: string[] = []
  const gap = fs * 2.2, small: { h: number; draw: (b: Box) => string }[] = []
  const has = (k: PanelKind) => f.panels.includes(k)
  // Margins inside a panel slot: room for axis labels at the left and bottom, the letter at the top.
  const inner = (b: Box): Box => ({ x: b.x + fs * 5, y: b.y + fs * 1.6, w: b.w - fs * 6.2, h: b.h - fs * 4.6 })
  let ads: Adsorption | null = null
  if (f.panels.some(p => ADSORPTION_PANELS.includes(p))) {
    if (!s.adsorption) notes.push('The adsorption panels need an "adsorption" entry in the settings.')
    else try {
      ads = pre.adsorption instanceof Error ? null : (pre.adsorption ?? adsorptionOf(t, s.adsorption))
      if (!ads) notes.push((pre.adsorption as Error).message)
    } catch (e) { notes.push((e as Error).message) }
  }
  const q = ads && adsorbed(ads, s.adsorption!.cutoff)
  const marks: Mark[] = ads ? ads.tracks.map((k, i) => ({ atoms: k.atoms, color: trackColor(th, i) })) : []
  if (has('structure')) small.push({ h: 1, draw: b => {
    try { return snapshot(pre.scene ?? new Scene(t), s.frame, s.view, ms, { ...b, x: b.x + fs, w: b.w - fs, y: b.y + fs * 0.4, h: b.h - fs * 0.8 }, fs, th, marks, pre.atomLimit) }
    catch (e) { notes.push((e as Error).message); return `<text x="${n2(b.x + b.w / 2)}" y="${n2(b.y + b.h / 2)}" text-anchor="middle" font-size="${fs}" fill="${th.muted}">Too many atoms to draw</text>` }
  } })
  if (pre.cursor) caption.push('Animation: the structure and the line in the plots against time show the same frame.')
  else if (has('structure')) caption.push(`Structure: frame ${s.frame}${s.time ? ` at ${+(s.frame * s.time.perFrame).toPrecision(8)} ${s.time.unit}` : ''}, counting from 0${ms.length && s.view.values ? '; the values next to it are of this frame' : ''}.`)
  if (has('fes')) {
    if (ms.length < 2) notes.push('The free-energy map needs two measurements.')
    else {
      small.push({ h: 1, draw: b => energyMap(inner(b), s, vs[0], vs[1], fs, th).svg })
      caption.push(`Free energy −kT ln P(${ms[0].label}, ${ms[1].label}) at ${f.temperature} K from ${t.frames.length} frames, relative to the most populated bin; unvisited bins are white.`)
    }
  }
  if (has('distribution')) {
    if (!ms.length) notes.push('The distribution needs a measurement.')
    for (const k of ['dihedral', 'angle', 'distance'] as const) {
      const ids = ms.flatMap((m, i) => (kindOf(m) === k ? [i] : []))
      if (ids.length) small.push({ h: 0.8, draw: b => distribution(inner(b), s, ids, vs, fs, th).svg })
    }
  }
  if (ads && q) {
    const [a, c] = [ads, q]
    if (has('profile')) small.push({ h: 0.8, draw: b => densityPlot(inner(b), a, c, fs, th).svg })
    if (has('tilt')) {
      if (c.tilt) small.push({ h: 0.8, draw: b => tiltPlot(inner(b), a, c, fs, th).svg })
      else notes.push(a.tilt ? 'No molecule is adsorbed, so there is no tilt to show.' : `${a.species} has no clear axis, so no tilt is shown. Choose one in adsorption.axis.`)
    }
    caption.push(...adsorptionCaption(a, c, k => (s.time ? `${+(k * s.time.perFrame).toPrecision(8)} ${s.time.unit}` : `frame ${k}`), has))
    notes.push(...a.notes)
  }
  if (has('rdf')) {
    try {
      const r = pre.rdf ?? rdf(t, ...f.rdf.pair, { rmax: f.rdf.rmax })
      small.push({ h: 0.8, draw: b => rdfPlot(inner(b), r, f.rdf.pair, fs, th).svg })
      caption.push(`g(r) for ${f.rdf.pair.join('–')} pairs, averaged over ${r.frames} frames, up to ${r.rmax.toFixed(1)} Å.`)
    } catch (e) { notes.push((e as Error).message) }
  }
  const per = W > 330 ? 3 : 2
  const slots: { b: Box; svg: string }[] = []
  let y = 0
  const row = (items: typeof small) => {
    const w = (W - gap * (items.length - 1)) / items.length
    const h = Math.min(w * Math.max(...items.map(i => i.h)), W * (per === 3 ? 0.36 : 0.62))
    items.forEach((it, k) => { const b = { x: k * (w + gap), y, w, h }; slots.push({ b, svg: it.draw(b) }) })
    y += h + gap * 0.7
  }
  const cursor = (p: Plot) => (pre.cursor ? `<path d="M${n2(p.x(s.frame * (s.time?.perFrame ?? 1)))} ${n2(p.box.y)}v${n2(p.box.h)}" stroke="${th.ink}" stroke-width="${n2(fs * 0.15)}"/>` : '')
  const first = small.splice(0, small.length > per && small.length % per === 1 ? per - 1 : per)
  if (first.length) row(first)
  if (has('timeseries')) {
    if (!ms.length) notes.push('The time series needs a measurement.')
    else {
      const one = fs * (ms.length > 2 ? 6.5 : 8), g = fs * 1.7, h = ms.length * one + (ms.length - 1) * g + fs * 4.4
      let g2 = ''
      ms.forEach((_, i) => {
        const p = strip({ x: fs * 4.4, y: y + fs * 1.4 + i * (one + g), w: W - fs * 6, h: one }, s, i, vs[i], fs, th, i < ms.length - 1)
        g2 += p.svg + cursor(p)
      })
      slots.push({ b: { x: 0, y, w: W, h }, svg: g2 })
      y += h + gap * 0.7
    }
  }
  if (ads && q) {
    // Both share the time axis, so they are drawn at the same width.
    const both = has('heights') && has('coverage'), ax = timeAxis(s, ads.frames), x = fs * 4.4, w = W - fs * 9.6
    const wide = (h: number, foot: number, draw: (b: Box) => Plot) => { const p = draw({ x, y: y + fs * 1.4, w, h: h - fs * (1.4 + foot) }); slots.push({ b: { x: 0, y, w: W, h }, svg: p.svg + cursor(p) }); y += h + (foot > 2 ? gap * 0.7 : 0) }
    if (has('heights')) wide(fs * (both ? 15.5 : 18.5), both ? 0.8 : 4, b => heightMap(b, ads, q, ax, fs, th, both))
    if (has('coverage')) wide(fs * 13, 4, b => coveragePlot(b, ads, q, ax, fs, th))
  }
  while (small.length) row(small.splice(0, small.length === per + 1 ? per - 1 : per))
  const H = Math.max(y - gap * 0.7, fs * 4)
  for (let i = 0; i < ms.length; i++) {
    const k = kindOf(ms[i]), q = summary(vs[i], k), d = k === 'distance' ? 2 : 1
    caption.push(`${ms[i].label}: ${q.mean.toFixed(d).replace('-', '−')} ± ${q.sd.toFixed(d)}${k === 'distance' ? ' Å' : '°'} (${k === 'dihedral' ? 'circular ' : ''}mean ± SD of ${q.n} frames, not a standard error${k === 'dihedral' && q.sd > 60 ? '; the distribution is broad, so the mean is not a typical value' : ''}).`)
  }
  const letters = slots.length > 1 ? slots.map((q, i) => `<text x="${n2(q.b.x)}" y="${n2(q.b.y + fs * 1.1)}" font-size="${n2(fs * 1.25)}" font-weight="700" fill="${th.ink}">${'abcdefghij'[i]}</text>`).join('') : ''
  const heightMm = H / MM
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${f.width}mm" height="${n2(heightMm)}mm" viewBox="0 0 ${n2(W)} ${n2(H)}" font-family="Arial, Helvetica, sans-serif">${slots.map(q => `<g>${q.svg}</g>`).join('')}${letters}</svg>`,
    widthMm: f.width, heightMm, caption: caption.join(' '), notes,
  }
}
