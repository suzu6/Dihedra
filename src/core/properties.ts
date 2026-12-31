import type { Cell, Trajectory } from './types.ts'
import { frames, type Frame, type FrameSource } from './source.ts'
import { findBonds } from './bonds.ts'
import { cellVolume, cellWidths, minImage, type MinImage } from './cell.ts'
import { atomicMass, isMetal } from './elements.ts'
import { formula } from './molecules.ts'

/**
 * A number per frame that needs no choice of atoms. 'file:energy' is what the file itself says under that name.
 * Which of them a trajectory has is decided by planProperties().
 */
export type PropertyId = 'density' | 'volume' | 'rmsd' | `file:${string}`
export const isProperty = (v: unknown): v is PropertyId => typeof v === 'string' && /^(density|volume|rmsd|file:.{1,60})$/.test(v)
/** Å³ and u to g/cm³. */
const G_CM3 = 1.66053907
export const UNITS: Record<string, string> = { density: 'g/cm³', volume: 'nm³', rmsd: 'Å' }
export const unitOfProperty = (id: PropertyId): string => UNITS[id] ?? ''

/** The atoms that the RMSD compares with the first frame. */
export type Body = {
  atoms: Uint32Array
  /** Position in `atoms` of the bonded neighbour through which each atom is placed. Atoms come after their parent. */
  parent: Uint32Array
  /** A sheet or solid that goes on through the cell boundary. It cannot turn, so only its shift is taken out. */
  endless: boolean
  formula: string
  /** Places in the first frame, whole across the boundaries, with the centre at 0. */
  ref: Float64Array
  /** Which of `atoms` count. The others, such as hydrogens, only connect them. */
  counts: Uint8Array
  counted: number
}
export type PropertyPlan = {
  available: PropertyId[]
  /** What to show when nothing is asked for. */
  usual: PropertyId[]
  body: Body | null
  /** Mass in u of everything in the cell, or 0 if an element is unknown. */
  mass: number
}
type System = { n: number; symbols: string[] }

/** Decides from the first frame what can be followed. */
export function planProperties(sys: System, first: Pick<Frame, 'pos' | 'cell' | 'values'>, bonds?: ArrayLike<number>): PropertyPlan {
  const { cell } = first, solid = !!cell && cell.pbc.every(Boolean), known = sys.symbols.every(s => s !== 'X')
  const body = findBody(sys, first.pos, cell, bonds ?? findBonds(first.pos, sys.symbols, cell)), file = Object.keys(first.values ?? {}).map(k => `file:${k}` as const)
  const available: PropertyId[] = [...(solid && known ? ['density' as const] : []), ...(solid ? ['volume' as const] : []), ...(body ? ['rmsd' as const] : []), ...file]
  const one = (r: RegExp) => file.filter(k => r.test(k)).slice(0, 1)
  // The density of a slab counts the empty space above it, so its volume says more.
  const size = solid ? [known && !body?.endless ? 'density' as const : 'volume' as const] : []
  return { available, usual: [...size, ...(body ? ['rmsd' as const] : []), ...one(/energy|:(e|pe|epot)$/i), ...one(/^file:temp/i), ...one(/^file:press/i)], body, mass: known ? sys.symbols.reduce((m, s) => m + atomicMass(s), 0) : 0 }
}

/** The one large molecule of a system, or its surface. Null when there are only small or many equal molecules, where no RMSD stands for all. */
function findBody({ n, symbols }: System, pos: ArrayLike<number>, cell: Cell | null, bonds: ArrayLike<number>): Body | null {
  const first = new Uint32Array(n + 1)
  for (let k = 0; k < bonds.length; k++) first[bonds[k] + 1]++
  for (let i = 0; i < n; i++) first[i + 1] += first[i]
  const fill = first.slice(), nb = new Uint32Array(bonds.length)
  for (let k = 0; k < bonds.length; k += 2) { nb[fill[bonds[k]]++] = bonds[k + 1]; nb[fill[bonds[k + 1]]++] = bonds[k] }

  const place = new Int32Array(n).fill(-1), at = new Float64Array(3 * n), mi = minImage(cell), d = [0, 0, 0]
  const parts: { atoms: number[]; parent: number[]; endless: boolean; heavy: number }[] = []
  for (let r = 0; r < n; r++) {
    if (place[r] >= 0) continue
    const p = { atoms: [r], parent: [0], endless: false, heavy: 0 }
    place[r] = 0
    for (let k = 0; k < 3; k++) at[3 * r + k] = pos[3 * r + k]
    for (let q = 0; q < p.atoms.length; q++) {
      const i = p.atoms[q]
      if (symbols[i] !== 'H') p.heavy++
      for (let s = first[i]; s < first[i + 1]; s++) {
        const j = nb[s]
        for (let k = 0; k < 3; k++) d[k] = pos[3 * j + k] - pos[3 * i + k]
        mi(d)
        if (place[j] < 0) { place[j] = p.atoms.length; p.atoms.push(j); p.parent.push(q); for (let k = 0; k < 3; k++) at[3 * j + k] = at[3 * i + k] + d[k] }
        // A bond that ends on another copy of an atom means that the group meets itself across the cell.
        else if (Math.abs(at[3 * i] + d[0] - at[3 * j]) + Math.abs(at[3 * i + 1] + d[1] - at[3 * j + 1]) + Math.abs(at[3 * i + 2] + d[2] - at[3 * j + 2]) > 0.1) p.endless = true
      }
    }
    parts.push(p)
  }
  const sheets = parts.filter(p => p.endless), endless = sheets.length > 0
  let atoms: number[], parent: number[] = []
  if (endless) atoms = sheets.flatMap(p => p.atoms)
  else {
    const most = parts.reduce((m, p) => Math.max(m, p.heavy), 0), big = parts.filter(p => p.heavy === most)
    if (most < 4 || big.length > 1) return null
    ;({ atoms, parent } = big[0])
  }
  // Molecules bonded to a metal are not part of it.
  const metal = atoms.filter(i => isMetal(symbols[i])).length, heavy = atoms.filter(i => symbols[i] !== 'H').length, bare = metal >= 13 && metal > 0.8 * heavy
  const counts = Uint8Array.from(atoms, i => +(bare ? isMetal(symbols[i]) : symbols[i] !== 'H')), counted = counts.reduce((a, c) => a + c, 0)
  if (counted < 4) return null
  const ref = Float64Array.from({ length: 3 * atoms.length }, (_, k) => (endless ? pos : at)[3 * atoms[Math.floor(k / 3)] + (k % 3)])
  centre(ref, counts, counted)
  return { atoms: Uint32Array.from(atoms), parent: Uint32Array.from(parent), endless, formula: formula(atoms.filter((_, q) => !bare || counts[q]).map(i => symbols[i])), ref, counts, counted }
}
function centre(x: Float64Array, counts: Uint8Array, counted: number): void {
  for (let k = 0; k < 3; k++) {
    let c = 0
    for (let q = 0; q < counts.length; q++) if (counts[q]) c += x[3 * q + k]
    c /= counted
    for (let q = 0; q < counts.length; q++) x[3 * q + k] -= c
  }
}

/** The largest eigenvalue of a symmetric 4 × 4 matrix, by Jacobi rotations. */
function largest(a: number[][]): number {
  for (let sweep = 0; sweep < 20; sweep++) {
    let off = 0, all = 0
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { all += a[i][j] ** 2; if (i !== j) off += a[i][j] ** 2 }
    if (off <= 1e-28 * all) break
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 4; j++) {
      if (!a[i][j]) continue
      const h = (a[j][j] - a[i][i]) / (2 * a[i][j]), t = (h < 0 ? -1 : 1) / (Math.abs(h) + Math.hypot(h, 1)), c = 1 / Math.hypot(t, 1), s = t * c
      for (let k = 0; k < 4; k++) { const [x, y] = [a[k][i], a[k][j]]; a[k][i] = c * x - s * y; a[k][j] = s * x + c * y }
      for (let k = 0; k < 4; k++) { const [x, y] = [a[i][k], a[j][k]]; a[i][k] = c * x - s * y; a[j][k] = s * x + c * y }
    }
  }
  return Math.max(a[0][0], a[1][1], a[2][2], a[3][3])
}

/** Computes properties frame by frame. Keeps no frames. */
export class PropertyReader {
  private plan: PropertyPlan
  private ids: PropertyId[]
  private cell: Cell | null | undefined
  private mi: MinImage = () => {}
  private volume = NaN
  /** Half the smallest width of the cell. A bond longer than this could point to the wrong copy. */
  private half = Infinity
  private x: Float64Array
  constructor(plan: PropertyPlan, ids: PropertyId[]) {
    for (const id of ids) if (!plan.available.includes(id)) throw new Error(missing(id, plan))
    this.plan = plan; this.ids = ids
    this.x = new Float64Array(3 * (plan.body?.atoms.length ?? 0))
  }
  at({ pos, cell, values }: Pick<Frame, 'pos' | 'cell' | 'values'>): number[] {
    if (cell !== this.cell) {
      this.cell = cell; this.mi = minImage(cell)
      this.volume = cell ? cellVolume(cell.m) : NaN
      this.half = cell ? Math.min(...cellWidths(cell.m).map((w, k) => (cell.pbc[k] ? w / 2 : Infinity))) : Infinity
    }
    return this.ids.map(id => (id === 'density' ? (this.plan.mass * G_CM3) / this.volume : id === 'volume' ? this.volume / 1000 : id === 'rmsd' ? this.rmsd(pos) : values?.[id.slice(5)] ?? NaN))
  }
  /** Root mean square distance of the counted atoms from their places in the first frame, after the best shift, and for a molecule the best turn. */
  private rmsd(pos: ArrayLike<number>): number {
    const { atoms, parent, endless, ref, counts, counted } = this.plan.body!, { x, mi } = this, d = [0, 0, 0], a = atoms[0]
    for (let k = 0; k < 3; k++) x[k] = endless ? 0 : pos[3 * a + k]
    for (let q = 1; q < atoms.length; q++) {
      const j = atoms[q], i = endless ? a : atoms[parent[q]]
      // In a solid, the copy is the one nearest to the old place, so bonds may break. A molecule turns, so it is put together along its bonds.
      for (let k = 0; k < 3; k++) d[k] = pos[3 * j + k] - pos[3 * i + k] - (endless ? ref[3 * q + k] - ref[k] : 0)
      mi(d)
      if (!endless && Math.hypot(d[0], d[1], d[2]) >= this.half) return NaN
      for (let k = 0; k < 3; k++) x[3 * q + k] = d[k] + (endless ? 0 : x[3 * parent[q] + k])
    }
    centre(x, counts, counted)
    let sum = 0
    if (endless) { for (let q = 0; q < atoms.length; q++) if (counts[q]) sum += x[3 * q] ** 2 + x[3 * q + 1] ** 2 + x[3 * q + 2] ** 2; return Math.sqrt(sum / counted) }
    // Horn's quaternion method: the largest eigenvalue belongs to the best proper rotation, never to a mirror image.
    const s = new Float64Array(9)
    for (let q = 0; q < atoms.length; q++) if (counts[q]) for (let k = 0; k < 3; k++) { sum += x[3 * q + k] ** 2 + ref[3 * q + k] ** 2; for (let l = 0; l < 3; l++) s[3 * k + l] += x[3 * q + k] * ref[3 * q + l] }
    const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = s
    const top = largest([[xx + yy + zz, yz - zy, zx - xz, xy - yx], [yz - zy, xx - yy - zz, xy + yx, zx + xz], [zx - xz, xy + yx, yy - xx - zz, yz + zy], [xy - yx, zx + xz, yz + zy, zz - xx - yy]])
    return Math.sqrt(Math.max(0, sum - 2 * top) / counted)
  }
}
function missing(id: PropertyId, p: PropertyPlan): string {
  const why = id === 'rmsd' ? 'there is no single large molecule or surface to compare' : id === 'density' || id === 'volume' ? `the file has no cell that is periodic in three directions${id === 'density' ? ', or an unknown element' : ''}` : 'the file does not have it'
  return `No ${id}: ${why}. This file has ${p.available.join(', ') || 'none of these'}.`
}

/** Properties at every frame, in one pass that holds one frame at a time. */
export async function propertiesFrom(s: FrameSource, ids: PropertyId[], plan?: PropertyPlan): Promise<Float64Array[]> {
  const out = ids.map(() => new Float64Array(s.length))
  if (!ids.length) return out
  const r = new PropertyReader(plan ?? planProperties(s, await s.read(0)), ids)
  for await (const f of frames(s)) r.at(f).forEach((v, k) => { out[k][f.index] = v })
  return out
}
/** The same for a trajectory in memory, without waiting. */
export function propertiesOf(t: Trajectory, ids: PropertyId[]): Float64Array[] {
  const out = ids.map(() => new Float64Array(t.frames.length))
  if (!ids.length) return out
  const r = new PropertyReader(planProperties(t, { pos: t.frames[0], cell: t.cells[0], values: t.values?.[0] }), ids)
  t.frames.forEach((pos, f) => r.at({ pos, cell: t.cells[f], values: t.values?.[f] }).forEach((v, k) => { out[k][f] = v }))
  return out
}
