import type { Kind } from './types.ts'

const RAD = Math.PI / 180
/** kJ/mol/K */
export const KB = 0.00831446261815324
export const ENERGY_UNITS = { 'kJ/mol': 1, 'kcal/mol': 1 / 4.184 } as const

/** Mean and standard deviation. Dihedrals use circular statistics, since −179° and 179° are 2° apart. */
export function summary(v: ArrayLike<number>, kind: Kind | 'scalar'): { mean: number; sd: number; n: number } {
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
export function rangeOf(kind: Kind | 'scalar', ...vs: ArrayLike<number>[]): Range {
  if (kind === 'dihedral') return [-180, 180]
  let [lo, hi] = [Infinity, -Infinity]
  for (const v of vs) for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i])) { lo = Math.min(lo, v[i]); hi = Math.max(hi, v[i]) }
  if (lo > hi) return [0, 1]
  const pad = (hi - lo || (kind === 'scalar' && Math.abs(hi) * 0.1) || 1) * 0.06
  return [kind === 'scalar' ? lo - pad : Math.max(0, lo - pad), kind === 'angle' ? Math.min(180, hi + pad) : hi + pad]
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

/** Fewer blocks than this say too little about the spread between them. */
const FEWEST_BLOCKS = 8
/** With fewer independent values than this, the result came out far too small in tests with known errors, so none is given. */
const FEWEST_INDEPENDENT = 20
/**
 * Standard error of the mean of values that follow each other in time, or null when they are too few for how long they stay correlated.
 * Blocks grow until the error no longer depends on their length: Flyvbjerg and Petersen, J. Chem. Phys. 1989, 91, 461, with the rule
 * B³ > 2 N (error / uncorrelated error)⁴ for the length, after Lee et al., Phys. Rev. E 2011, 83, 066706.
 */
export function blockError(v: ArrayLike<number>): number | null {
  const N = v.length
  if (N < 2) return null
  const spread = (B: number): number => {
    const k = Math.floor(N / B), from = N - k * B
    let mean = 0, m2 = 0
    for (let b = 0; b < k; b++) {
      let s = 0
      for (let i = 0; i < B; i++) s += v[from + b * B + i]
      const d = s / B - mean
      mean += d / (b + 1); m2 += d * (s / B - mean)
    }
    return Math.sqrt(m2 / (k - 1) / k)
  }
  const one = spread(1)
  if (!one) return 0
  for (let B = 2; N / B >= FEWEST_BLOCKS; B = Math.ceil(B * 1.2)) { const e = spread(B); if (B ** 3 > 2 * N * (e / one) ** 4) return N * (one / e) ** 2 < Math.min(N * 0.8, FEWEST_INDEPENDENT) ? null : e }
  return null
}

export type Average = {
  mean: number
  sd: number
  /** Values that are defined. */
  n: number
  /** Standard error of the mean, or null with the reason in `why`. */
  error: number | null
  /** 'broad': a dihedral over so wide a range that its mean is no typical value. 'correlated': too few independent values. */
  why?: 'broad' | 'correlated'
  /** How many independent values would give this error. */
  independent: number | null
  /** Change along the straight line through the values, from the first to the last, and the standard error of that change. */
  drift: number | null
  driftError: number | null
  /** The drift is more than 3 times its error. False does not mean that the simulation has settled. */
  drifts: boolean
  /** The first values differ from the rest by more than 4 times what chance allows, as when a run is still settling. By how much, and the standard error of that. */
  start: { n: number; by: number; error: number } | null
}
/** Mean, spread, error and drift of values that follow each other in time. */
export function average(v: ArrayLike<number>, kind: Kind | 'scalar'): Average {
  const { mean, sd, n } = summary(v, kind), none = { mean, sd, n, error: null, independent: null, drift: null, driftError: null, drifts: false, start: null }
  if (kind === 'dihedral' && sd > 60) return { ...none, why: 'broad' }
  const d: number[] = []
  // Dihedrals are taken as the shortest way from their circular mean.
  for (let i = 0; i < v.length; i++) if (Number.isFinite(v[i])) { const x = v[i] - mean; d.push(kind === 'dihedral' ? x - 360 * Math.round(x / 360) : x) }
  // A constant differs from its mean by rounding only.
  if (n > 1 && sd <= 1e-9 * Math.abs(mean)) return { ...none, sd: 0, error: 0, drift: 0, driftError: 0 }
  const mid = (n - 1) / 2
  let xy = 0, xx = 0
  d.forEach((y, i) => { xy += (i - mid) * y; xx += (i - mid) ** 2 })
  const slope = xx ? xy / xx : 0, drift = n > 2 ? slope * (n - 1) : null
  // The noise around the line, not the values, says how far a line would tilt by chance.
  const rest = n > 2 ? blockError(d.map((y, i) => y - slope * (i - mid))) : null, driftError = rest === null ? null : Math.sqrt(12) * rest
  // What stays correlated even around its own trend, such as a run that is still settling, gets no error either.
  const error = rest === null ? null : blockError(d)
  // A line misses a short start. After Geweke, the first part is compared with the rest, whose noise is the measure.
  let start: Average['start'] = null, worst = 4
  for (const share of [0.05, 0.1, 0.2]) {
    const h = Math.round(n * share), rest = d.slice(h), e = h >= 5 ? blockError(rest) : null
    if (!e) continue
    const mid = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length, by = mid(d.slice(0, h)) - mid(rest), wide = e * Math.sqrt(1 + rest.length / h)
    if (Math.abs(by) > worst * wide) { worst = Math.abs(by) / wide; start = { n: h, by, error: wide } }
  }
  return { mean, sd, n, start, error, ...(error === null ? { why: 'correlated' as const } : {}), independent: error ? Math.min(n, (sd / error) ** 2) : null, drift, driftError, drifts: drift !== null && driftError !== null && Math.abs(drift) > 3 * driftError }
}
/** Digits after the point that an error justifies: two of its own. */
export const digitsFor = (error: number): number => (error > 0 ? Math.max(0, Math.min(8, 1 - Math.floor(Math.log10(error)))) : 2)
