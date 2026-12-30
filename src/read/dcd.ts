import type { Cell } from '../core/types.ts'
import type { Frame } from '../core/source.ts'
import { makeCell } from '../core/cell.ts'
import { view, type ByteSource } from './bytes.ts'
import { fromLengths } from './cells.ts'

/** What a CHARMM, NAMD, LAMMPS or X-PLOR DCD says about itself. Every frame has the same size, so any frame can be read directly. */
export type Dcd = { n: number; frames: number; little: boolean; data: number; stride: number; cell: boolean; warnings: string[] }

export async function openDcd(src: ByteSource): Promise<Dcd> {
  const head = await src.read(0, 1 << 16), v = view(head)
  const bad = () => new Error('This is not a DCD file, or its header is damaged.')
  if (head.length < 100) throw bad()
  const little = v.getInt32(0, true) === 84
  if ((!little && v.getInt32(0) !== 84) || String.fromCharCode(...head.subarray(4, 8)) !== 'CORD') throw bad()
  const int = (o: number) => { if (o + 4 > head.length) throw bad(); return v.getInt32(o, little) }
  const flag = (k: number) => int(8 + 4 * k)
  const charmm = flag(19) !== 0
  if (flag(8)) throw new Error(`This DCD keeps ${flag(8)} atoms fixed and stores them only once. That is not supported: write it again with all atoms, for example with VMD or MDAnalysis.`)
  if (charmm && flag(11)) throw new Error('This DCD has a fourth dimension, which is not supported.')
  const title = int(92)
  const o = 92 + title + 8
  if (title < 4 || int(o) !== 4 || int(o + 8) !== 4) throw bad()
  const n = int(o + 4), data = o + 12
  if (n < 1) throw bad()
  const cell = charmm && flag(10) !== 0, stride = (cell ? 56 : 0) + 3 * (4 * n + 8)
  // The count in the header is often wrong after a crash or a restart, so the file size decides.
  const frames = Math.floor((src.size - data) / stride), warnings: string[] = []
  if (frames < 1) throw new Error('The DCD file has no complete frame.')
  if ((src.size - data) % stride) warnings.push(`The file ends inside frame ${frames}, which is left out.`)
  return { n, frames, little, data, stride, cell, warnings }
}

export async function readDcd(src: ByteSource, d: Dcd, index: number): Promise<Frame> {
  const at = d.data + index * d.stride, b = await src.read(at, at + d.stride), v = view(b), { n, little } = d
  const mark = (o: number, want: number) => { if (b.length < d.stride || v.getInt32(o, little) !== want || v.getInt32(o + 4 + want, little) !== want) throw new Error(`Frame ${index} of the DCD file is damaged.`) }
  let o = 0, cell: Cell | null = null
  if (d.cell) { mark(0, 48); cell = cellOf(Array.from({ length: 6 }, (_, k) => v.getFloat64(4 + 8 * k, little))); o = 56 }
  const pos = new Float32Array(3 * n)
  // The records are 4-byte aligned within the frame, so on the usual little-endian file they can be viewed directly.
  const direct = little && LITTLE && b.byteOffset % 4 === 0
  for (let k = 0; k < 3; k++, o += 4 * n + 8) {
    mark(o, 4 * n)
    if (direct) { const c = new Float32Array(b.buffer, b.byteOffset + o + 4, n); for (let i = 0; i < n; i++) pos[3 * i + k] = c[i] }
    else for (let i = 0; i < n; i++) pos[3 * i + k] = v.getFloat32(o + 4 + 4 * i, little)
  }
  return { index, pos, cell }
}
export const LITTLE = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1

/** The six numbers mean different things in different programs. The same rules as MDAnalysis tell them apart. */
function cellOf(u: number[]): Cell | null {
  const [A, g, B, b, a, C] = u
  const angles = [a, b, g]
  if (angles.every(x => x >= -1 && x <= 1)) return fromLengths([A, B, C], angles.map(x => 90 - (Math.asin(x) * 180) / Math.PI)) // NAMD and LAMMPS: cosines
  if (u.some(x => x < 0) || angles.some(x => x > 180)) return makeCell([A, g, b, g, B, a, b, a, C]) // CHARMM since version 25: a symmetric matrix
  return fromLengths([A, B, C], angles)
}
