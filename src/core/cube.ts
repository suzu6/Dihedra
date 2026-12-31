import { toSymbol } from './elements.ts'

/** Values on a regular grid, which need not be rectangular. */
export type Grid = {
  /** The first point, in Å. */
  origin: number[]
  /** Row vectors in Å from one point to the next, along the three directions of `size`. */
  steps: number[]
  size: [number, number, number]
  /** The last direction runs fastest. */
  values: Float32Array
}
export type Cube = {
  /** The two lines at the top of the file. */
  comment: string
  symbols: string[]
  /** xyzxyz… in Å, as fromArrays() takes them. */
  positions: Float32Array
  /** One grid, or one for each orbital in the file. The values keep the unit of the file. */
  grids: Grid[]
  /** The numbers of the orbitals, when the file has them. */
  orbitals?: number[]
}

/** CODATA 2018. */
const BOHR = 0.529177210903
const MAX_VALUES = 100e6

/** Reads a number as Fortran writes it, also 1.0D-05, and 1.0-100, where the exponent had no room for its letter. */
const number = (s: string): number => { const v = Number(s); return Number.isNaN(v) ? Number(s.replace(/[dD]/, 'e').replace(/(\d)([+-]\d+)$/, '$1e$2')) : v }

/** Reads a Gaussian cube file: atoms, and an orbital or a density on a grid. Lengths are in bohr, or in Å where the counts of points are negative. */
export function readCube(text: string): Cube {
  let at = 0
  const line = (): string => {
    if (at >= text.length) throw new Error('The cube file ends in its header.')
    const end = text.indexOf('\n', at), s = text.slice(at, end < 0 ? text.length : end)
    at = end < 0 ? text.length : end + 1
    return s.trim()
  }
  const numbers = (what: string, min: number): number[] => {
    const v = line().split(/\s+/).map(number)
    if (v.length < min || !v.slice(0, min).every(Number.isFinite)) throw new Error(`The cube file has no valid ${what}.`)
    return v
  }
  const comment = [line(), line()].join('\n').trim(), head = numbers('number of atoms and origin', 4), n = Math.abs(head[0])
  if (!Number.isInteger(n)) throw new Error('The cube file has no valid number of atoms.')
  const axes = [0, 1, 2].map(k => numbers(`axis ${k + 1}`, 4)), size = axes.map(a => Math.abs(a[0])) as Grid['size']
  if (!size.every(s => Number.isInteger(s) && s > 0)) throw new Error('The cube file has no valid grid size.')
  const unit = axes[0][0] < 0 ? 1 : BOHR
  if (axes.some(a => a[0] < 0 !== axes[0][0] < 0)) throw new Error('The axes of the cube file mix bohr and Å.')
  const steps = axes.flatMap(a => a.slice(1, 4).map(x => x * unit)), origin = head.slice(1, 4).map(x => x * unit)
  const atoms = Array.from({ length: n }, (_, i) => numbers(`atom ${i + 1}`, 5))
  let per = head.length > 4 && head[4] > 1 ? head[4] : 1, orbitals: number[] | undefined
  if (head[0] < 0) {
    // The number of orbitals and their own numbers, over as many lines as it takes.
    const ids = numbers('list of orbitals', 1)
    while (ids.length < ids[0] + 1) ids.push(...numbers('list of orbitals', 1))
    per = ids[0]; orbitals = ids.slice(1, per + 1)
  }
  const points = size[0] * size[1] * size[2], total = points * per
  if (!Number.isInteger(per) || per < 1 || total > MAX_VALUES) throw new Error(`The cube file promises ${total} values, which is not between 1 and ${MAX_VALUES}.`)
  const all = Array.from({ length: per }, () => new Float32Array(points))
  let i = 0
  for (const re = /\S+/g; ; i++) {
    re.lastIndex = at
    const m = re.exec(text)
    if (!m) break
    at = re.lastIndex
    const v = number(m[0])
    if (!Number.isFinite(v)) throw new Error(`Value ${i + 1} of the cube file is not a number: ${m[0].slice(0, 20)}`)
    if (i < total) all[i % per][Math.floor(i / per)] = v
  }
  if (i !== total) throw new Error(`The cube file has ${i} values, and its header promises ${total}.`)
  return {
    comment, symbols: atoms.map(a => toSymbol(String(a[0]))), positions: Float32Array.from(atoms.flatMap(a => a.slice(2, 5).map(x => x * unit))),
    grids: all.map(values => ({ origin, steps, size, values })), ...(orbitals ? { orbitals } : {}),
  }
}
