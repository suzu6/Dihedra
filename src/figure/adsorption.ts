import { DZ, FLAT, type Adsorbed, type Adsorption } from '../core/adsorption.ts'
import { axes, esc, line, n2, RAMP, type Axis, type Box, type Plot, type Theme } from './svg.ts'

type TimeAxis = Axis & { per: number }
/** Tracked molecules leave out the first colour, which is that of the density. */
export const trackColor = (th: Theme, i: number): string => th.series[1 + (i % 3)]
/** The averaged frames as a grey band. */
export function band(p: Plot, s: { average?: { start: number; stop: number } }, per: number, frames: number, th: Theme): string {
  if (!s.average) return ''
  const x0 = p.x(s.average.start * per), x1 = p.x(Math.min(s.average.stop, frames - 1) * per)
  return `<rect class="band" x="${n2(x0)}" y="${n2(p.box.y)}" width="${n2(Math.max(0.5, x1 - x0))}" height="${n2(p.box.h)}" fill="${th.grid}"/>`
}
/** Raises (up > 0) or lowers what stands between braces: "nm{−3}". Many fonts lack the small digits, and some renderers the baseline-shift property. */
const shifted = (s: string, fs: number, up: number): string => {
  let back = 0
  return s.split(/[{}]/).map((t, i) => {
    const dy = i % 2 ? -up * fs : back
    back = i % 2 ? up * fs : 0
    return t && (i % 2 ? `<tspan dy="${n2(dy)}" font-size="${n2(fs * 0.7)}">${esc(t)}</tspan>` : dy ? `<tspan dy="${n2(dy)}">${esc(t)}</tspan>` : esc(t))
  }).join('')
}
const subscript = (f: string, fs: number): string => shifted(f.replace(/\d+/g, '{$&}'), fs, -0.2)
const perVolume = (fs: number): string => shifted('nm{−3}', fs, 0.35)

/** Top of the height axis: enough to see the layers and some of the space behind them. */
export const heightRange = (a: Adsorption, q: Adsorbed): [number, number] => [0, Math.min(a.low + a.bins * DZ, Math.max(12, Math.ceil(q.cutoff * 2.5)))]
const dash = (d: string, color: string, fs: number) => `<path d="${d}" stroke="${color}" stroke-width="${n2(fs * 0.12)}" stroke-dasharray="${n2(fs * 0.45)} ${n2(fs * 0.3)}" fill="none"/>`

/** A distance from the nearest atom is not a height above a plane, so the axes say which one they show. */
const axisTitle = (a: Adsorption): string => (a.method === 'nearest' ? 'Distance to surface (Å)' : 'Height (Å)')
/** Marks panels whose numbers rest on a plane that the surface does not have. The figure may travel without its caption. */
const doubt = (b: Box, a: Adsorption, fs: number, th: Theme, y: number): string => {
  if (a.method !== 'plane' || a.uneven <= FLAT) return ''
  const s = 'Uneven surface: not reliable', w = fs * s.length * 0.53
  return `<rect x="${n2(b.x + b.w - w - fs * 0.7)}" y="${n2(b.y + y)}" width="${n2(w + fs * 0.5)}" height="${n2(fs * 1.35)}" fill="${th.surface}"/><text x="${n2(b.x + b.w - fs * 0.4)}" y="${n2(b.y + y + fs)}" text-anchor="end" font-size="${fs}" fill="#b3261e">${s}</text>`
}

/** Density of the molecules against time and height, with the paths of the tracked ones. Each colour step is a factor of two. */
export function heightMap(b: Box, a: Adsorption, q: Adsorbed, ax: TimeAxis, fs: number, th: Theme, hideX: boolean): Plot {
  const [lo, hi] = heightRange(a, q), rows = Math.max(1, Math.round((hi - lo) / 0.2)), step = Math.round((hi - lo) / DZ / rows), skip = Math.round((lo - a.low) / DZ)
  const p = axes(b, { ...ax, hideLabels: hideX }, { lo, hi, title: axisTitle(a) }, fs, th)
  // A frame covers the time around its own tick, so that map and lines agree.
  const cols = Math.min(a.frames, Math.max(1, Math.floor(b.w / 1.6))), per = a.frames / cols, last = Math.max(1, a.frames - 1)
  const v = new Float64Array(cols * rows)
  for (let c = 0; c < cols; c++) {
    const [f0, f1] = [Math.floor(c * per), Math.max(Math.floor(c * per) + 1, Math.floor((c + 1) * per))]
    for (let f = f0; f < f1; f++) for (let r = 0; r < rows; r++) for (let k = 0; k < step; k++) v[c * rows + r] += a.counts[f * a.bins + skip + r * step + k] ?? 0
    for (let r = 0; r < rows; r++) {
      let space = a.area * a.sides * ((step * DZ) / 10)
      if (a.space) { space = 0; for (let k = 0; k < step; k++) space += a.space[skip + r * step + k] ?? 0 }
      v[c * rows + r] = space ? v[c * rows + r] / ((f1 - f0) * space) : 0
    }
  }
  const top = v.reduce((m, x) => Math.max(m, x), 0), levels = 6, first = Math.floor(Math.log2(top || 1)) - levels + 1
  const color = (l: number) => RAMP[Math.round((l / (levels - 1)) * (RAMP.length - 1))]
  const paths: string[] = Array(levels).fill(''), dy = b.h / rows
  const X = (f: number) => Math.max(b.x, Math.min(b.x + b.w, b.x + ((f - 0.5) / last) * b.w))
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; ) {
    const at = (i: number) => { const x = v[i * rows + r]; return x > 0 ? Math.min(levels - 1, Math.floor(Math.log2(x)) - first) : -1 }
    const l = at(c)
    let e = c + 1
    while (e < cols && at(e) === l) e++
    if (l >= 0) paths[l] += `M${n2(X(Math.floor(c * per)))} ${n2(b.y + b.h - (r + 1) * dy - 0.05)}H${n2(X(Math.floor(e * per)) + 0.05)}v${n2(dy + 0.1)}H${n2(X(Math.floor(c * per)))}z`
    c = e
  }
  let g = paths.map((d, l) => (d ? `<path d="${d}" fill="${color(l)}"/>` : '')).join('')
  // The colour key sits in the right margin.
  const kx = b.x + b.w + fs * 0.8, kh = Math.min(b.h, fs * 9) / levels
  for (let l = 0; l < levels; l++) g += `<rect x="${n2(kx)}" y="${n2(b.y + (levels - 1 - l) * kh)}" width="${n2(fs * 0.9)}" height="${n2(kh + 0.05)}" fill="${color(l)}"/>`
  const num = (x: number) => (x >= 1 ? String(x) : x >= 0.1 ? x.toFixed(2).replace(/0$/, '') : x.toPrecision(1))
  for (let l = 1; l < levels; l++) g += `<text x="${n2(kx + fs * 1.2)}" y="${n2(b.y + (levels - l) * kh + fs * 0.32)}" font-size="${n2(fs * 0.9)}" fill="${th.ink}">${num(2 ** (first + l))}</text>`
  g += `<text x="${n2(kx)}" y="${n2(b.y + levels * kh + fs * 1.1)}" font-size="${n2(fs * 0.9)}" fill="${th.ink}">${perVolume(fs * 0.9)}</text>`
  g += dash(`M${n2(b.x)} ${n2(p.y(q.cutoff))}h${n2(b.w)}`, th.ink, fs)
  const clip = `h${Math.round(b.x)}-${Math.round(b.y)}`, t = { ...p, x: (f: number) => p.x(f * ax.per) }
  g += `<clipPath id="${clip}"><rect x="${n2(b.x)}" y="${n2(b.y)}" width="${n2(b.w)}" height="${n2(b.h)}"/></clipPath><g clip-path="url(#${clip})">`
  // Long runs cross the cutoff many times, so their lines are thinner and let the map show.
  const thin = Math.max(0.55, Math.min(1, (b.w / fs) * 2 / a.frames))
  a.tracks.forEach((k, i) => {
    // Out of range counts as absent, and so does the jump through the middle of the gap.
    const h = k.height.map(x => (x > hi ? NaN : x))
    g += line(t, h, th.surface, fs * 0.45 * thin) + line(t, h, trackColor(th, i), fs * 0.2 * thin)
  })
  g += '</g>'
  let x = b.x + fs * 0.6
  for (const [i, k] of a.tracks.entries()) {
    const w = fs * (2 + k.label.length * 0.58)
    g += `<rect x="${n2(x - fs * 0.3)}" y="${n2(b.y + fs * 0.2)}" width="${n2(w)}" height="${n2(fs * 1.35)}" fill="${th.surface}"/><path d="M${n2(x)} ${n2(b.y + fs * 0.9)}h${n2(fs)}" stroke="${trackColor(th, i)}" stroke-width="${n2(fs * 0.25)}"/><text x="${n2(x + fs * 1.3)}" y="${n2(b.y + fs * 1.25)}" font-size="${fs}" fill="${th.ink}">${esc(k.label)}</text>`
    x += w + fs * 0.4
  }
  g += doubt(b, a, fs, th, fs * 0.2)
  return { ...p, svg: g + p.svg }
}

/** Adsorbed molecules against time, with the mean over the averaged frames. */
export function coveragePlot(b: Box, a: Adsorption, q: Adsorbed, ax: TimeAxis, fs: number, th: Theme): Plot {
  const p = axes(b, ax, { lo: 0, hi: Math.max(1, q.count.reduce((m, v) => Math.max(m, v), 0) * 1.08), title: 'Adsorbed' }, fs, th)
  const { start, stop = a.frames } = a.options, y = n2(p.y(q.mean)), x0 = n2(p.x(start * ax.per)), x1 = n2(p.x(Math.min(stop, a.frames - 1) * ax.per)), r = q.count
  const grey = start || stop < a.frames ? band(p, { average: { start, stop } }, ax.per, a.frames, th) : ''
  return { ...p, svg: grey + line({ ...p, x: f => p.x(f * ax.per) }, r, th.series[0], fs * 0.13) + dash(`M${x0} ${y}H${x1}`, th.ink, fs) + doubt(b, a, fs, th, b.h - fs * 1.5) + p.svg }
}

/** Density against height. One species in nm⁻³; several relative to their own maxima, because a solvent would flatten the rest. */
export function densityPlot(b: Box, a: Adsorption, q: Adsorbed, fs: number, th: Theme): Plot {
  const [lo, hi] = heightRange(a, q), skip = Math.round((lo - a.low) / DZ), many = a.density.length > 1
  const ds = a.density.map(d => d.rho.subarray(skip, skip + Math.round((hi - lo) / DZ))), tops = ds.map(d => d.reduce((m, v) => Math.max(m, v), 0) || 1)
  const p = axes(b, { lo, hi, title: axisTitle(a) }, { lo: 0, hi: many ? 1.25 : tops[0] * 1.08, title: many ? 'Density / maximum' : `Density (${perVolume(fs)}<tspan dy="${n2(fs * 0.35)}">)</tspan>` }, fs, th)
  let g = '', x = b.x + b.w
  ds.forEach((d, i) => { g = line({ ...p, x: k => p.x(lo + (k + 0.5) * DZ) }, many ? d.map(v => v / tops[i]) : d, th.series[i], fs * 0.17) + g })
  g += dash(`M${n2(p.x(q.cutoff))} ${n2(b.y + (many ? fs * 1.4 : 0))}V${n2(b.y + b.h)}`, th.ink, fs)
  if (many) for (let i = ds.length - 1; i >= 0; i--) {
    x -= fs * (2 + a.density[i].formula.length * 0.62)
    g += `<rect x="${n2(x)}" y="${n2(b.y)}" width="${n2(fs * 0.8)}" height="${n2(fs * 0.8)}" fill="${th.series[i]}"/><text x="${n2(x + fs * 1.1)}" y="${n2(b.y + fs * 0.75)}" font-size="${fs}" fill="${th.ink}">${subscript(a.density[i].formula, fs)}</text>`
  }
  else g += `<text x="${n2(p.x(q.cutoff) + fs * 0.5)}" y="${n2(b.y + fs)}" font-size="${fs}" fill="${th.ink}">${q.cutoff.toFixed(1)} Å</text>`
  g += doubt(b, a, fs, th, fs * 1.6)
  return { ...p, svg: g + p.svg }
}

/** Orientation of the adsorbed molecules relative to a random one, which is 1 everywhere. */
export function tiltPlot(b: Box, a: Adsorption, q: Adsorbed, fs: number, th: Theme): Plot {
  const t = a.tilt!, v = q.tilt!, top = Math.max(1.2, v.reduce((m, x) => Math.max(m, x), 0)) * 1.18, w = t.max / t.bins
  const p = axes(b, { lo: 0, hi: t.max, title: `Tilt of the ${t.what} (°)`, degrees: true, ticks: t.max === 90 ? [0, 30, 60, 90] : [0, 45, 90, 135, 180] }, { lo: 0, hi: top, title: 'P / P(random)', ticks: undefined }, fs, th)
  let d = `M${n2(p.x(0))} ${n2(p.y(0))}`
  v.forEach((x, k) => { d += `V${n2(p.y(x))}H${n2(p.x((k + 1) * w))}` })
  let g = `<path d="${d}V${n2(p.y(0))}" fill="${th.series[0]}" fill-opacity=".14" stroke="${th.series[0]}" stroke-width="${n2(fs * 0.12)}" stroke-linejoin="round"/>` + dash(`M${n2(b.x)} ${n2(p.y(1))}h${n2(b.w)}`, th.ink, fs)
  const word = t.flat === 90 ? ['standing', 'lying'] : t.flat === 0 ? ['lying', 'standing'] : null
  if (word) g += `<text x="${n2(b.x + fs * 0.4)}" y="${n2(b.y + fs * 0.8)}" font-size="${fs}" fill="${th.muted}">${word[0]}</text><text x="${n2(b.x + b.w)}" y="${n2(b.y + fs * 0.8)}" text-anchor="end" font-size="${fs}" fill="${th.muted}">${word[1]}</text>`
  g += doubt(b, a, fs, th, b.h - fs * 1.5)
  return { ...p, svg: g + p.svg }
}

/** Says how every number was made, because the choice of cutoff and reference changes them. */
export function adsorptionCaption(a: Adsorption, q: Adsorbed, time: (frame: number) => string, has: (k: 'heights' | 'coverage' | 'profile' | 'tilt') => boolean): string[] {
  const { start, stop = a.frames } = a.options, from = stop < a.frames ? `frames from ${time(start)} to ${time(stop - 1)}` : start ? `frames from ${time(start)}` : 'all frames', face = a.sides === 2 ? 'the nearer face' : `the ${a.options.sides} face`
  const share = `${(100 * a.uneven).toFixed(0)}%`
  const out = a.method === 'nearest' ? [`Distances are those from the ${a.species} centres of mass to the nearest atom of the surface${a.sides === 2 ? '' : `, on its ${a.options.sides} side`} in the same frame${a.uneven > FLAT ? `, because the surface is not flat: ${share} of its area is more than 1 Å off the plane of the outermost layer` : ''}.${has('profile') || has('heights') ? ' Densities are divided by the space at each distance, taken from the first frame.' : ''}`] : [`Heights are those of the ${a.species} centres of mass above ${face}: the mean plane of the outermost surface layer in the same frame (${[...new Set(a.referenceAtoms)].join(' and ')} atoms${a.sides === 2 ? ' per face' : ''}, spread ${a.roughness.toFixed(2)} Å).${a.uneven > FLAT ? ` The surface is not flat: ${share} of its area is more than 1 Å off this plane, so these numbers are not reliable.` : a.uneven >= 0.01 ? ` ${share} of the area is more than 1 Å off this plane, and heights there are not exact.` : ''}`]
  if (has('heights')) out.push(`Height map: number density, doubling with every colour step${a.tracks.length ? `; the lines follow the circled molecules, named by one atom` : ''}.`)
  if (has('profile')) out.push(`Density profile over ${from}${a.density.length > 1 ? `; maxima ${a.density.map(d => `${d.formula} ${d.rho.reduce((m, v) => Math.max(m, v), 0).toPrecision(3)} nm⁻³`).join(', ')}` : ''}.`)
  out.push(`Adsorbed means below ${q.cutoff.toFixed(1)} Å (dashed; ${q.auto ? 'automatic, where the density has fallen 90% of the way behind the first layer' : 'chosen by hand'}): ${q.mean.toFixed(1)} ± ${q.sd.toFixed(1)} of ${a.molecules} molecules (mean ± SD over ${from}; ${q.error === null ? 'no standard error, because the count stays correlated for too long' : `standard error ${q.error.toPrecision(2)} from block averages`}), ${q.coverage.toPrecision(3)} per nm² of ${a.method === 'nearest' ? 'the flat cross-section of the cell' : 'face'}. With a cutoff 0.5 Å shorter or longer the mean is ${q.range.map(v => v.toFixed(1)).join(' or ')}.`)
  if (has('tilt') && q.tilt) out.push(`Tilt: angle between the ${a.tilt!.what} and the outward surface normal${a.method === 'nearest' ? ' at the place of the molecule' : ''} for adsorbed molecules over ${from}, divided by the probability for random orientations (dashed, 1).`)
  return out
}
