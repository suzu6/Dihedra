import type { Cell, Measurement, Trajectory } from './types.ts'
import { minImage, type MinImage } from './cell.ts'
import { chain, checkAtoms, value } from './measure.ts'

export type Frame = {
  /** 0-based position in the source. */
  index: number
  /** xyzxyz… in Å. The caller may keep it: a source never writes into it again. */
  pos: Float32Array
  cell: Cell | null
  /** Simulation time in ps, when the file has it. */
  time?: number
  /** Other numbers that the file gives for this frame, by name and in its own units, such as an energy. */
  values?: Record<string, number>
}

/**
 * A trajectory whose frames are fetched one at a time, so its size is not limited by memory.
 * Code that walks over frames should take this, and not a Trajectory, which holds every frame.
 */
export type FrameSource = {
  /** Number of atoms. Constant over the trajectory, and in the same order in every frame. */
  readonly n: number
  readonly symbols: string[]
  readonly names?: string[]
  readonly resnames?: string[]
  /** Number of frames. */
  readonly length: number
  readonly warnings: string[]
  /** Any order is allowed. Rejects when the index is out of range or the file is damaged there. */
  read(index: number): Promise<Frame>
  /** Releases the file behind the source, if there is one. */
  close?(): Promise<void>
}

export type FrameRange = { start?: number; /** Exclusive. */ stop?: number; step?: number }

/** Presents a trajectory that is already in memory. Its arrays are shared, not copied. */
export function fromTrajectory(t: Trajectory): FrameSource {
  return {
    n: t.n, symbols: t.symbols, names: t.names, resnames: t.resnames, warnings: t.warnings, length: t.frames.length,
    async read(index) { checkIndex(index, t.frames.length); return { index, pos: t.frames[index], cell: t.cells[index], ...(t.values?.[index] ? { values: t.values[index] } : {}) } },
  }
}
/** Time of the first frame and between frames in ps, looked up in a few of them. Null when the file has no times, or uneven ones. */
export async function timing(s: FrameSource): Promise<{ first: number; perFrame: number } | null> {
  const last = s.length - 1, at = [...new Set([0, 1, Math.floor(last / 2), last])].filter(i => i <= last), ts: number[] = []
  if (last < 1) return null
  for (const i of at) { const { time } = await s.read(i); if (time === undefined) return null; ts.push(time) }
  const per = (ts.at(-1)! - ts[0]) / last
  // Times are often stored with 32 bits, which leaves about 7 digits.
  return per > 0 && ts.every((t, k) => Math.abs(t - ts[0] - per * at[k]) <= 1e-3 * per + 1e-6 * Math.abs(t)) ? { first: ts[0], perFrame: +per.toPrecision(6) } : null
}
export function checkIndex(i: number, length: number): void {
  if (!Number.isInteger(i) || i < 0 || i >= length) throw new Error(`Frame ${i} does not exist. Frames run from 0 to ${length - 1}.`)
}

/** The frame numbers that a range selects. */
export function frameIndices(length: number, { start = 0, stop = length, step = 1 }: FrameRange = {}): number[] {
  if (![start, stop, step].every(Number.isInteger) || start < 0 || stop < start || step < 1) throw new Error('A frame range needs integers with 0 ≤ start ≤ stop and step ≥ 1.')
  const out: number[] = []
  for (let f = start; f < Math.min(stop, length); f += step) out.push(f)
  return out
}

/** Walks over frames in order, holding one at a time: `for await (const { pos, cell } of frames(source))`. */
export async function* frames(s: FrameSource, range?: FrameRange): AsyncGenerator<Frame> {
  for (const f of frameIndices(s.length, range)) yield s.read(f)
}

/** Several measurements in one pass over the frames. Same numbers as series() on a Trajectory. */
export async function seriesFrom(s: FrameSource, ms: Measurement[], range?: FrameRange): Promise<Float64Array[]> {
  for (const m of ms) checkAtoms(m, s.n)
  const ids = frameIndices(s.length, range), out = ms.map(() => new Float64Array(ids.length))
  let cell: Cell | null | undefined, mi: MinImage = () => {}, k = 0
  for await (const f of frames(s, range)) {
    if (f.cell !== cell) mi = minImage((cell = f.cell))
    ms.forEach((m, i) => { out[i][k] = value(chain(f.pos, m.atoms, mi)) })
    k++
  }
  return out
}

/** Copies the selected frames into memory, for code that needs a Trajectory. Refuses more than `maxBytes` of coordinates. */
export async function toTrajectory(s: FrameSource, range?: FrameRange, maxBytes = 2 ** 31): Promise<Trajectory> {
  const count = frameIndices(s.length, range).length, size = count * s.n * 12
  if (size > maxBytes) throw new Error(`${count} frames of ${s.n} atoms need ${(size / 1e9).toFixed(1)} GB of memory. Choose fewer frames.`)
  const t: Trajectory = { n: s.n, symbols: s.symbols, names: s.names, resnames: s.resnames, frames: [], cells: [], warnings: [...s.warnings] }
  for await (const f of frames(s, range)) { t.frames.push(f.pos); t.cells.push(f.cell); if (f.values) (t.values ??= [])[t.frames.length - 1] = f.values }
  return t
}
