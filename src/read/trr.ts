import type { Frame } from '../core/source.ts'
import { makeCell } from '../core/cell.ts'
import { breather, Skimmer, view, type ByteSource, type Progress } from './bytes.ts'

/** Where the coordinates of one GROMACS TRR frame are. Frames that hold only velocities or forces are passed over. */
export type TrrFrame = { box: number; x: number; double: boolean; time: number }
const HEAD = 24 + 13 * 4 + 16

export async function indexTrr(src: ByteSource, onProgress?: Progress): Promise<{ n: number; frames: TrrFrame[]; warnings: string[] }> {
  const s = new Skimmer(src), rest = breather(onProgress), frames: TrrFrame[] = [], warnings: string[] = []
  let n = 0, at = 0
  while (at < src.size) {
    const b = await s.get(at, HEAD + 8), v = view(b)
    const cut = () => { warnings.push(`The file ends inside frame ${frames.length}, which is left out.`) }
    if (b.length < 24 + 13 * 4 + 8) { cut(); break }
    const name = v.getInt32(8), h = 12 + Math.ceil(name / 4) * 4
    if (v.getInt32(0) !== 1993 || name !== 12) throw new Error(at ? `Frame ${frames.length} of the TRR file is damaged.` : 'This is not a TRR file.')
    // Sizes in bytes: input record, energies, box, virial, pressure, topology, symbols, coordinates, velocities, forces. Then atoms, step, nre.
    const q = Array.from({ length: 13 }, (_, k) => v.getInt32(h + 4 * k)), [ir, e, box, vir, pres, top, sym, x, vel, force, m] = q
    if (q.slice(0, 11).some(c => c < 0) || m < 1) throw new Error(`Frame ${frames.length} of the TRR file is damaged.`)
    const double = x ? x === 24 * m : vel ? vel === 24 * m : force ? force === 24 * m : box === 72
    const body = at + h + 52 + (double ? 16 : 8)
    const end = body + ir + e + box + vir + pres + top + sym + x + vel + force
    if (end > src.size) { cut(); break }
    if (x) {
      if (n && m !== n) throw new Error(`Frame ${frames.length} has ${m} atoms, but the first frame has ${n}. A changing atom count is not supported.`)
      n = m
      const to = h + 52
      frames.push({ box: box ? body + ir + e : 0, x: end - force - vel - x, double, time: double ? v.getFloat64(to) : v.getFloat32(to) })
    }
    at = end
    await rest(at / src.size)
  }
  if (!frames.length) throw new Error('The TRR file has no complete frame with coordinates.')
  return { n, frames, warnings }
}

export async function readTrr(src: ByteSource, n: number, t: TrrFrame, index: number): Promise<Frame> {
  const w = t.double ? 8 : 4
  const numbers = async (at: number, count: number, out: Float32Array | Float64Array) => {
    const v = view(await src.read(at, at + count * w))
    for (let k = 0; k < count; k++) out[k] = (t.double ? v.getFloat64(8 * k) : v.getFloat32(4 * k)) * 10
    return out
  }
  const box = t.box ? await numbers(t.box, 9, new Float64Array(9)) : []
  return { index, pos: (await numbers(t.x, 3 * n, new Float32Array(3 * n))) as Float32Array, cell: makeCell(Array.from(box, v => +v.toPrecision(7))), time: t.time }
}
