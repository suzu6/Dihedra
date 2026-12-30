import type { Cell, Kind, Measurement, Trajectory } from './types.ts'
import { minImage, type MinImage } from './cell.ts'

const DEG = 180 / Math.PI
export const kindOf = (m: Measurement): Kind => {
  const k = ({ 2: 'distance', 3: 'angle', 4: 'dihedral' } as const)[m.atoms.length as 2 | 3 | 4]
  if (!k) throw new Error(`A measurement needs 2, 3 or 4 atoms, got ${m.atoms.length}.`)
  return k
}
export const unitOf = (k: Kind): string => (k === 'distance' ? 'Å' : '°')

/** Points of the measured chain, each placed at the image nearest to the one before it. */
export function chain(pos: ArrayLike<number>, atoms: number[], mi: MinImage): number[][] {
  const at = (i: number) => [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]]
  const out = [at(atoms[0])]
  for (let k = 1; k < atoms.length; k++) {
    const [a, b] = [at(atoms[k - 1]), at(atoms[k])]
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    mi(d)
    const p = out[k - 1]
    out.push([p[0] + d[0], p[1] + d[1], p[2] + d[2]])
  }
  return out
}

const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: number[]) => Math.hypot(a[0], a[1], a[2])

/** Distance (Å), angle (0…180°) or dihedral (−180…180°, IUPAC sign: positive is clockwise looking from atom 2 to 3). NaN if undefined. */
export function value(p: number[][]): number {
  if (p.length === 2) return norm(sub(p[1], p[0]))
  if (p.length === 3) {
    const [u, v] = [sub(p[0], p[1]), sub(p[2], p[1])]
    if (!norm(u) || !norm(v)) return NaN
    return Math.atan2(norm(cross(u, v)), dot(u, v)) * DEG
  }
  const [b1, b2, b3] = [sub(p[1], p[0]), sub(p[2], p[1]), sub(p[3], p[2])]
  const [n1, n2] = [cross(b1, b2), cross(b2, b3)]
  if (norm(n1) < 1e-9 || norm(n2) < 1e-9) return NaN
  return Math.atan2(norm(b2) * dot(b1, n2), dot(n1, n2)) * DEG
}

/** Refuses a measurement that is not 2 to 4 atoms of a system of n. */
export function checkAtoms(m: Measurement, n: number): void {
  kindOf(m)
  for (const i of m.atoms) if (!Number.isInteger(i) || i < 0 || i >= n) throw new Error(`Atom ${i} is out of range 0…${n - 1}.`)
}

/** The measurement at every frame. */
export function series(t: Trajectory, m: Measurement): Float64Array {
  checkAtoms(m, t.n)
  const out = new Float64Array(t.frames.length)
  let cell: Cell | null | undefined
  let mi: MinImage = () => {}
  for (let f = 0; f < out.length; f++) {
    if (t.cells[f] !== cell) mi = minImage((cell = t.cells[f]))
    out[f] = value(chain(t.frames[f], m.atoms, mi))
  }
  return out
}
