export type Box = { x: number; y: number; w: number; h: number }
export type Theme = { ink: string; muted: string; axis: string; grid: string; surface: string; series: string[] }

/** Series colours pass colour-vision checks between neighbours in this order. */
export const PAPER: Theme = { ink: '#191919', muted: '#444444', axis: '#191919', grid: '#e7e7e7', surface: '#ffffff', series: ['#257de0', '#f47230', '#00b894', '#f2a600'] }
/** Light to dark. */
export const RAMP = ['#cce3fd', '#b6d5f8', '#9dc8f7', '#84b9f3', '#6aabf1', '#519ced', '#338ced', '#257de0', '#2370cd', '#1b64be', '#1757ac', '#0f4a96', '#0e3d7e']

export const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
export const n2 = (v: number): string => (Math.round(v * 100) / 100).toString()

export function niceStep(span: number, count: number): number {
  const raw = span / Math.max(1, count)
  const p = 10 ** Math.floor(Math.log10(raw))
  return [1, 2, 2.5, 5, 10].map(k => k * p).find(s => s >= raw * 0.999)!
}
export function ticks(lo: number, hi: number, count: number, degrees = false): number[] {
  // One tick does not show a scale, so ask for more until there are two.
  for (let c = count; ; c++) { const t = ticksAt(lo, hi, c, degrees); if (t.length > 1 || c > count + 8) return t }
}
function ticksAt(lo: number, hi: number, count: number, degrees: boolean): number[] {
  const step = degrees && hi - lo === 360 ? (count >= 4 ? 90 : 180) : degrees ? ([5, 10, 15, 30, 45, 60, 90, 180].find(s => (hi - lo) / s <= count * 1.01) ?? 360) : niceStep(hi - lo, count)
  const out: number[] = []
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-9; k++) out.push(+(k * step).toPrecision(12))
  return out
}
export const label = (v: number, all: number[]): string => {
  const step = all.length > 1 ? Math.abs(all[1] - all[0]) : Math.abs(v) || 1
  let d = 0
  while (d < 8 && Math.abs(step * 10 ** d - Math.round(step * 10 ** d)) > 1e-6) d++
  return v.toFixed(d).replace('-', '−')
}

/** Width of a number in Arial-like fonts, per font size. */
export const textWidth = (l: string): number => [...l].reduce((w, c) => w + (c === '.' ? 0.278 : c === '−' ? 0.584 : 0.556), 0)

export type Axis = { lo: number; hi: number; title: string; degrees?: boolean; ticks?: number[]; hideLabels?: boolean }
export type Plot = { svg: string; box: Box; x: (v: number) => number; y: (v: number) => number }

/** Axes with outward ticks. Titles may contain SVG markup, so callers escape anything from a file. */
export function axes(b: Box, ax: Axis, ay: Axis, fs: number, th: Theme, frame = false): Plot {
  const x = (v: number) => b.x + ((v - ax.lo) / (ax.hi - ax.lo)) * b.w
  const y = (v: number) => b.y + b.h - ((v - ay.lo) / (ay.hi - ay.lo)) * b.h
  const tx = ax.ticks ?? ticks(ax.lo, ax.hi, Math.max(2, Math.floor(b.w / (fs * 4.5))), ax.degrees)
  const ty = ay.ticks ?? ticks(ay.lo, ay.hi, Math.max(2, Math.floor(b.h / (fs * 2.6))), ay.degrees)
  const tl = fs * 0.4
  let s = `<path d="${tx.map(v => `M${n2(x(v))} ${n2(b.y + b.h)}v${n2(tl)}`).join('')}${ty.map(v => `M${n2(b.x)} ${n2(y(v))}h${n2(-tl)}`).join('')}" stroke="${th.axis}" stroke-width=".6" fill="none"/>`
  s += frame
    ? `<rect x="${n2(b.x)}" y="${n2(b.y)}" width="${n2(b.w)}" height="${n2(b.h)}" fill="none" stroke="${th.axis}" stroke-width=".6"/>`
    : `<path d="M${n2(b.x)} ${n2(b.y)}V${n2(b.y + b.h)}H${n2(b.x + b.w)}" fill="none" stroke="${th.axis}" stroke-width=".6"/>`
  const t = (X: number, Y: number, a: string, txt: string, extra = '') => `<text x="${n2(X)}" y="${n2(Y)}" text-anchor="${a}" ${extra}>${txt}</text>`
  let wide = 0
  if (!ax.hideLabels) s += tx.map(v => t(x(v), b.y + b.h + tl + fs, 'middle', label(v, tx))).join('')
  if (!ay.hideLabels) for (const v of ty) { const l = label(v, ty); wide = Math.max(wide, textWidth(l)); s += t(b.x - tl - fs * 0.25, y(v) + fs * 0.35, 'end', l) }
  if (ax.title && !ax.hideLabels) s += t(b.x + b.w / 2, b.y + b.h + tl + fs * 2.35, 'middle', ax.title)
  if (ay.title) { const X = b.x - tl - fs * (0.75 + wide), Y = b.y + b.h / 2; s += t(X, Y, 'middle', ay.title, `transform="rotate(-90 ${n2(X)} ${n2(Y)})"`) }
  return { svg: `<g fill="${th.ink}" font-size="${fs}">${s}</g>`, box: b, x, y }
}

/** One path for many samples. Points that fall on the same quarter unit are drawn once, so nothing visible is lost. */
export function dots(p: Plot, v: ArrayLike<number>, color: string, size: number): string {
  const seen = new Set<string>()
  let d = ''
  for (let i = 0; i < v.length; i++) {
    if (!Number.isFinite(v[i])) continue
    const k = `M${Math.round(p.x(i) * 4) / 4} ${Math.round(p.y(v[i]) * 4) / 4}`
    if (!seen.has(k)) { seen.add(k); d += k + 'h0' }
  }
  return `<path d="${d}" stroke="${color}" stroke-width="${size}" stroke-linecap="round" fill="none"/>`
}
/** A line that keeps the minimum and maximum of every quarter-unit column, so spikes survive. Breaks at undefined values. */
export function line(p: Plot, v: ArrayLike<number>, color: string, width: number): string {
  let d = '', pen = false, col = NaN, lo = 0, hi = 0, end = 0
  const flush = () => {
    if (Number.isNaN(col)) return
    const X = col / 4
    d += `${pen ? 'L' : 'M'}${X} ${n2(lo)}` + (hi !== lo ? `V${n2(hi)}` : '') + (end !== hi ? `V${n2(end)}` : '')
    pen = true
  }
  for (let i = 0; i < v.length; i++) {
    if (!Number.isFinite(v[i])) { flush(); pen = false; col = NaN; continue }
    const c = Math.round(p.x(i) * 4), y = p.y(v[i])
    if (c !== col) { flush(); col = c; lo = hi = end = y } else { lo = Math.min(lo, y); hi = Math.max(hi, y); end = y }
  }
  flush()
  return `<path d="${d}" stroke="${color}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round" fill="none"/>`
}
