import type { Trajectory } from './types.ts'
import { cellVolume, cellWidths } from './cell.ts'
import { neighbours } from './neighbours.ts'

export type Rdf = { r: Float64Array; g: Float64Array; rmax: number; frames: number }

/**
 * g(r) between two elements, up to 10 Å unless rmax says otherwise. The radius is limited to half the smallest cell width, beyond which the
 * minimum image misses neighbours. Yields progress (0…1) so a caller can keep a page responsive.
 */
export function* rdfSteps(t: Trajectory, a: string, b: string, opts: { rmax?: number; bins?: number; maxFrames?: number } = {}): Generator<number, Rdf> {
  const A: number[] = [], B: number[] = []
  t.symbols.forEach((s, i) => { if (s === a) A.push(i); if (s === b) B.push(i) })
  if (!A.length || !B.length) throw new Error(`No ${!A.length ? a : b} atoms in this trajectory.`)
  if (a === b && A.length < 2) throw new Error(`g(r) needs at least two ${a} atoms.`)
  const stride = Math.max(1, Math.ceil(t.frames.length / (opts.maxFrames ?? 100)))
  let half = Infinity
  for (let f = 0; f < t.frames.length; f += stride) {
    const c = t.cells[f]
    if (!c || !c.pbc.every(Boolean)) throw new Error('g(r) needs a cell that is periodic in three directions.')
    half = Math.min(half, ...cellWidths(c.m).map(w => w / 2))
  }
  const rmax = Math.min(opts.rmax ?? 10, half)
  const bins = opts.bins ?? Math.max(20, Math.round(rmax / 0.05))
  const dr = rmax / bins
  const g = new Float64Array(bins)
  const d = new Float64Array(3)
  let frames = 0
  for (let f = 0; f < t.frames.length; f += stride) {
    const cell = t.cells[f]!
    const near = neighbours(t.frames[f], Uint32Array.from(B), cell, rmax)
    const h = new Float64Array(bins)
    for (let x = 0; x < A.length; x++) {
      near(A[x], (_, r2) => { h[Math.min(bins - 1, (Math.sqrt(r2) / dr) | 0)]++ })
      if (x % 512 === 511) yield (f + (stride * x) / A.length) / t.frames.length
    }
    const pairs = a === b ? A.length * (A.length - 1) : A.length * B.length
    const V = cellVolume(cell.m)
    for (let k = 0; k < bins; k++) g[k] += h[k] / ((pairs / V) * ((4 * Math.PI) / 3) * ((k + 1) ** 3 - k ** 3) * dr ** 3)
    frames++
    yield Math.min(1, (f + stride) / t.frames.length)
  }
  return { r: g.map((_, k) => (k + 0.5) * dr), g: g.map(v => v / frames), rmax, frames }
}
export function rdf(t: Trajectory, a: string, b: string, opts?: { rmax?: number; bins?: number; maxFrames?: number }): Rdf {
  const it = rdfSteps(t, a, b, opts)
  for (;;) { const s = it.next(); if (s.done) return s.value }
}
