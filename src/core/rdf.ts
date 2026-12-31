import type { Cell, Trajectory } from './types.ts'
import type { FrameSource } from './source.ts'
import { cellVolume, cellWidths } from './cell.ts'
import { neighbours } from './neighbours.ts'

export type Rdf = { r: Float64Array; g: Float64Array; rmax: number; frames: number }

export type RdfOptions = { rmax?: number; bins?: number; maxFrames?: number; /** Frames to average, the last one not included. */ start?: number; stop?: number }

type Plan = { A: Uint32Array; B: Uint32Array; same: boolean; stride: number }
function plan(symbols: string[], length: number, a: string, b: string, opts: RdfOptions): Plan {
  const of = (e: string) => Uint32Array.from(symbols.flatMap((s, i) => (s === e ? [i] : [])))
  const A = of(a), B = of(b)
  if (!A.length || !B.length) throw new Error(`No ${!A.length ? a : b} atoms in this trajectory.`)
  if (a === b && A.length < 2) throw new Error(`g(r) needs at least two ${a} atoms.`)
  return { A, B, same: a === b, stride: Math.max(1, Math.ceil((length - (opts.start ?? 0)) / (opts.maxFrames ?? 100))) }
}
/** Half the smallest width of a cell, beyond which the minimum image misses neighbours. */
function reach(c: Cell | null): number {
  if (!c || !c.pbc.every(Boolean)) throw new Error('g(r) needs a cell that is periodic in three directions.')
  return Math.min(...cellWidths(c.m).map(w => w / 2))
}
class Sum {
  readonly g: Float64Array
  readonly dr: number
  readonly rmax: number
  private frames = 0
  private readonly p: Plan
  constructor(p: Plan, half: number, opts: RdfOptions) {
    this.p = p
    this.rmax = Math.min(opts.rmax ?? 10, half)
    this.g = new Float64Array(opts.bins ?? Math.max(20, Math.round(this.rmax / 0.05)))
    this.dr = this.rmax / this.g.length
  }
  /** Adds one frame. Yields the part of it that is done. */
  *add(pos: Float32Array, cell: Cell): Generator<number, void> {
    const { A, B, same } = this.p, { g, dr } = this, bins = g.length, near = neighbours(pos, B, cell, this.rmax), h = new Float64Array(bins)
    for (let x = 0; x < A.length; x++) {
      near(A[x], (_, r2) => { h[Math.min(bins - 1, (Math.sqrt(r2) / dr) | 0)]++ })
      if (x % 512 === 511) yield x / A.length
    }
    const pairs = same ? A.length * (A.length - 1) : A.length * B.length, V = cellVolume(cell.m)
    for (let k = 0; k < bins; k++) g[k] += h[k] / ((pairs / V) * ((4 * Math.PI) / 3) * ((k + 1) ** 3 - k ** 3) * dr ** 3)
    this.frames++
  }
  result(): Rdf { return { r: this.g.map((_, k) => (k + 0.5) * this.dr), g: this.g.map(v => v / this.frames), rmax: this.rmax, frames: this.frames } }
}

/**
 * g(r) between two elements, up to 10 Å unless rmax says otherwise. The radius is limited to half the smallest cell width, beyond which the
 * minimum image misses neighbours. Yields progress (0…1) so a caller can keep a page responsive.
 */
export function* rdfSteps(t: Trajectory, a: string, b: string, opts: RdfOptions = {}): Generator<number, Rdf> {
  const from = opts.start ?? 0, L = Math.min(opts.stop ?? Infinity, t.frames.length), p = plan(t.symbols, L, a, b, opts)
  let half = Infinity
  for (let f = from; f < L; f += p.stride) half = Math.min(half, reach(t.cells[f]))
  const sum = new Sum(p, half, opts)
  for (let f = from; f < L; f += p.stride) {
    for (const part of sum.add(t.frames[f], t.cells[f]!)) yield (f - from + p.stride * part) / (L - from)
    yield Math.min(1, (f - from + p.stride) / (L - from))
  }
  return sum.result()
}
/** The same for a source. Reads the chosen frames twice, first for their cells, so that only one is held at a time. */
export async function* rdfFrom(s: FrameSource, a: string, b: string, opts: RdfOptions = {}): AsyncGenerator<number, Rdf> {
  const from = opts.start ?? 0, L = Math.min(opts.stop ?? Infinity, s.length), p = plan(s.symbols, L, a, b, opts)
  let half = Infinity
  for (let f = from; f < L; f += p.stride) { half = Math.min(half, reach((await s.read(f)).cell)); yield 0 }
  const sum = new Sum(p, half, opts)
  for (let f = from; f < L; f += p.stride) {
    const { pos, cell } = await s.read(f)
    for (const part of sum.add(pos, cell!)) yield (f - from + p.stride * part) / (L - from)
    yield Math.min(1, (f - from + p.stride) / (L - from))
  }
  return sum.result()
}
export function rdf(t: Trajectory, a: string, b: string, opts?: RdfOptions): Rdf {
  const it = rdfSteps(t, a, b, opts)
  for (;;) { const s = it.next(); if (s.done) return s.value }
}
