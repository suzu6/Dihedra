import type { Kind } from './types.ts'

const RAD = Math.PI / 180
/** kJ/mol/K */
export const KB = 0.00831446261815324
export const ENERGY_UNITS = { 'kJ/mol': 1, 'kcal/mol': 1 / 4.184 } as const

/** Mean and standard deviation. Dihedrals use circular statistics, since −179° and 179° are 2° apart. */
export function summary(v: ArrayLike<number>, kind: Kind): { mean: number; sd: number; n: number } {
  let n = 0
  if (kind === 'dihedral') {
    let [c, s] = [0, 0]
    for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i])) { c += Math.cos(v[i] * RAD); s += Math.sin(v[i] * RAD); n++ }
    const R = Math.min(1, Math.hypot(c, s) / n)
    return { mean: Math.atan2(s, c) / RAD, sd: Math.sqrt(-2 * Math.log(R)) / RAD, n }
  }
  let [mean, m2] = [0, 0]
  for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i])) { n++; const d = v[i] - mean; mean += d / n; m2 += d * (v[i] - mean) }
  return { mean, sd: Math.sqrt(m2 / Math.max(1, n - 1)), n }
}

export type Range = [number, number]
/** Axis range for a kind: full turn for dihedrals, data range with a margin otherwise. */
export function rangeOf(kind: Kind, ...vs: ArrayLike<number>[]): Range {
  if (kind === 'dihedral') return [-180, 180]
  let [lo, hi] = [Infinity, -Infinity]
  for (const v of vs) for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i])) { lo = Math.min(lo, v[i]); hi = Math.max(hi, v[i]) }
  if (lo > hi) return [0, 1]
  const pad = (hi - lo || 1) * 0.06
  return [Math.max(0, lo - pad), kind === 'angle' ? Math.min(180, hi + pad) : hi + pad]
}

const bin = (x: number, [lo, hi]: Range, n: number, periodic: boolean): number => {
  if (!Number.isFinite(x)) return -1
  const i = Math.floor(((x - lo) / (hi - lo)) * n)
  return periodic ? ((i % n) + n) % n : i === n ? n - 1 : i < 0 || i > n ? -1 : i
}

/** Probability density per unit of x. Integrates to 1 over the finite values in range. */
export function density(v: ArrayLike<number>, range: Range, bins: number, periodic = false): Float64Array {
  const h = new Float64Array(bins)
  let n = 0
  for (let i = 0; i < v.length; i++) { const b = bin(v[i], range, bins, periodic); if (b >= 0) { h[b]++; n++ } }
  const w = (range[1] - range[0]) / bins
  return h.map(c => (n ? c / n / w : 0))
}

/**
 * Free energy −kT ln P(x, y) in kJ/mol, zero at the most populated bin. Bins that were never visited are NaN, not a large number.
 * P is the raw histogram: no Jacobian is removed for angles or distances. Row-major in y.
 */
export function freeEnergy(x: ArrayLike<number>, y: ArrayLike<number>, rx: Range, ry: Range, nx: number, ny: number, T: number, px = false, py = false): Float64Array {
  const h = new Float64Array(nx * ny)
  let max = 0
  for (let i = 0; i < x.length; i++) {
    const [a, b] = [bin(x[i], rx, nx, px), bin(y[i], ry, ny, py)]
    if (a >= 0 && b >= 0) max = Math.max(max, ++h[b * nx + a])
  }
  return h.map(c => (c ? -KB * T * Math.log(c / max) : NaN))
}
