import type { Cell } from './types.ts'
import { checkIndex, type FrameSource } from './source.ts'
import { makeCell } from './cell.ts'
import { SYMBOLS } from './elements.ts'

export type Arrays = {
  /** One element symbol per atom, or atomic numbers instead. */
  symbols?: string[]
  numbers?: ArrayLike<number>
  /** xyzxyz… in Å, one frame after another. One frame is a single structure. */
  positions: ArrayLike<number>
  /** Row vectors a, b, c in Å: 9 numbers for all frames, or 9 for each. */
  cell?: ArrayLike<number> | null
  /** Directions in which the cell repeats. Default: all three. */
  pbc?: [boolean, boolean, boolean]
  names?: string[]
  resnames?: string[]
  /** Time of each frame in ps. */
  time?: ArrayLike<number>
}

/** Presents coordinates that a program already has as a source of frames. The arrays are shared, and converted one frame at a time. */
export function fromArrays(a: Arrays): FrameSource {
  const symbols = a.symbols ?? Array.from(a.numbers ?? [], z => SYMBOLS[z] ?? 'X'), n = symbols.length, size = 3 * n, length = a.positions.length / size, cells = a.cell ? a.cell.length / 9 : 0
  if (!n) throw new Error('fromArrays() needs symbols or numbers, one for each atom.')
  if (!Number.isInteger(length) || !length) throw new Error(`positions has ${a.positions.length} numbers, which is not a multiple of 3 × ${n} atoms.`)
  if (a.cell && cells !== 1 && cells !== length) throw new Error(`cell must have 9 numbers, or 9 for each of the ${length} frames.`)
  for (const k of ['names', 'resnames'] as const) if (a[k] && a[k].length !== n) throw new Error(`${k} must have one entry for each of the ${n} atoms.`)
  if (a.time && a.time.length !== length) throw new Error(`time must have one number for each of the ${length} frames.`)
  const cellAt = (f: number): Cell | null => (a.cell ? makeCell(Array.from({ length: 9 }, (_, k) => a.cell![9 * f + k]), a.pbc) : null), only = cells === 1 ? cellAt(0) : null
  return {
    n, symbols, names: a.names, resnames: a.resnames, length, warnings: [],
    async read(index) {
      checkIndex(index, length)
      const pos = new Float32Array(size), from = index * size
      for (let i = 0; i < size; i++) {
        const v = a.positions[from + i]
        if (!Number.isFinite(v)) throw new Error(`Frame ${index} has no position for atom ${Math.floor(i / 3)}.`)
        pos[i] = v
      }
      return { index, pos, cell: cells > 1 ? cellAt(index) : only, ...(a.time ? { time: a.time[index] } : {}) }
    },
  }
}
