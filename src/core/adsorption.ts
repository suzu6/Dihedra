import type { Cell, Trajectory } from './types.ts'
import type { Frame, FrameSource } from './source.ts'
import { frames } from './source.ts'
import { cellVolume, cellWidths, invert, minImage, type MinImage } from './cell.ts'
import { findBonds } from './bonds.ts'
import { atomicMass, covalentRadius, isMetal } from './elements.ts'
import { formula } from './molecules.ts'
import { blockError } from './stats.ts'
import { NearestAtom } from './nearest.ts'

/** Two sets of atoms, counted within one molecule in file order. The axis runs from the centre of one to the centre of the other. */
export type AxisAtoms = { from: number[]; to: number[] }
export type AdsorptionOptions = {
  /** Which atoms are the surface. 'auto' takes everything bonded into an endless sheet or solid in the first frame. */
  surface: 'auto' | { elements: string[] } | { resnames: string[] }
  /** Formula of the molecule to follow, such as CO2. By default the most common one that is not water. */
  species?: string
  /** A slab in a periodic cell has two faces. 'both' measures every molecule from the nearer one. */
  sides: 'both' | 'top' | 'bottom'
  /** A molecule counts as adsorbed below this height in Å. 'auto' takes the end of the first layer in the density profile. */
  cutoff: 'auto' | number
  /** The direction whose tilt is measured: the long axis, the normal of a flat molecule, or chosen atoms. */
  axis: 'auto' | 'long' | 'normal' | AxisAtoms
  /** First frame of the averages. Earlier frames still show in the time plots. */
  start: number
  /** Frame at which the averages end, not included. By default they run to the last one. */
  stop?: number
  /**
   * What the height is. 'plane' is the distance above the mean plane of the outermost layer, which only means something on a flat surface.
   * 'nearest' is the distance from the nearest surface atom, which works on steps and rough surfaces. 'auto' takes the plane if the face is flat in the first frame.
   */
  height: 'auto' | 'plane' | 'nearest'
  /** Any atom of each molecule whose height is drawn on its own. */
  track: number[]
}
export const ADSORPTION_DEFAULTS: AdsorptionOptions = { surface: 'auto', sides: 'both', cutoff: 'auto', axis: 'auto', height: 'auto', start: 0, track: [] }

/** Height step in Å. Cutoffs are rounded to it, so that counts are exact. */
export const DZ = 0.1
const LOW = -2, HIGH = 40, THETA = 18
/** Distances from the nearest atom are followed up to here, in Å. */
const REACH = 15
/** A face is flat when at most this share of its area lies more than 1 Å off the plane of the outermost layer. */
export const FLAT = 0.05
const OFF = 1
/** Thrown when the system has no surface to analyse, which is normal for most trajectories. */
export class NoSurface extends Error {}

type Axis = { kind: 'long' | 'normal' | 'atoms'; atoms?: AxisAtoms; polar: boolean; what: string }
type Species = { formula: string; /** Molecule numbers. */ ids: number[] }
export type Surface = {
  atoms: Uint32Array
  /** The cell direction that the surface does not span: 0, 1 or 2. */
  axis: number
  /** Atoms of the outermost layer on each face. Their mean position is height zero, in every frame. */
  top: Uint32Array
  bottom: Uint32Array
  /** Share of the area of each face, top first, that lies more than 1 Å above or below its reference layer, or where there is no atom at all. */
  uneven: [number, number]
  /** How far each face reaches below its reference layer, in Å. Infinity where a hole goes through. */
  depth: [number, number]
}
/** What belongs to what, decided once from the first frame. */
export type Plan = {
  surface: Surface
  /** Atoms of molecule m are atoms[start[m]…start[m+1]]. Each is bonded to an earlier one, whose place is in parent. */
  start: Uint32Array
  atoms: Uint32Array
  parent: Uint32Array
  moleculeOf: Int32Array
  species: Species[]
  notes: string[]
  /** Surface atoms outside the reference layers, top first. */
  loose: [number, number]
}

type System = { n: number; symbols: string[]; resnames?: string[] }

/** Places along the surface normal, in Å from a point in the emptiest part of the cell, so that the slab is never cut in two. */
function along(cell: Cell, k: number): { L: number; pbc: boolean; n: number[]; at: (x: number, y: number, z: number) => number } {
  const v = invert(cell.m), L = 1 / Math.hypot(v[k], v[3 + k], v[6 + k]), n = [v[k] * L, v[3 + k] * L, v[6 + k] * L]
  return { L, pbc: cell.pbc[k], n, at: (x, y, z) => x * n[0] + y * n[1] + z * n[2] }
}
/** The largest stretch without surface atoms: its width in Å and its middle. */
function emptiest(pos: ArrayLike<number>, ids: Uint32Array, a: ReturnType<typeof along>): { gap: number; mid: number } {
  const N = Math.max(16, Math.ceil(a.L / 0.25)), full = new Uint8Array(N)
  for (const i of ids) { const f = a.at(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]) / a.L; full[Math.min(N - 1, Math.floor((f - Math.floor(f)) * N))] = 1 }
  let best = 0, end = 0
  for (let i = 0, run = 0; i < 2 * N; i++) { run = full[i % N] ? 0 : run + 1; if (run > best && run <= N) { best = run; end = i } }
  return { gap: (best * a.L) / N, mid: ((end + 1 - best / 2) * a.L) / N }
}
const wrap = (x: number, L: number): number => x - L * Math.floor(x / L)

const listed = (mark: Uint8Array): Uint32Array => { const out = new Uint32Array(mark.reduce((s, m) => s + m, 0)); for (let i = 0, k = 0; i < mark.length; i++) if (mark[i]) out[k++] = i; return out }
/** The cell direction with the widest space free of these atoms. */
function openAxis(pos: ArrayLike<number>, ids: Uint32Array, cell: Cell): { axis: number; gap: number } {
  let axis = 0, gap = -1
  for (let k = 0; k < 3; k++) { const g = cell.pbc[k] ? emptiest(pos, ids, along(cell, k)).gap : Infinity; if (g > gap) { gap = g; axis = k } }
  return { axis, gap }
}
/** Molecules bonded to a metal are not part of it. In an oxide, other elements lie between the metal atoms; on a metal, only outside. */
function bareMetal(symbols: string[], pos: ArrayLike<number>, cell: Cell, mark: Uint8Array): void {
  const metal = mark.map((m, i) => +(m === 1 && isMetal(symbols[i]))), ids = listed(metal), all = listed(mark)
  if (!ids.length || ids.length === all.length) return
  const a = along(cell, openAxis(pos, ids, cell).axis), o = a.pbc ? emptiest(pos, ids, a).mid : 0
  const u = (i: number) => { const s = a.at(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]) - o; return a.pbc ? wrap(s, a.L) : s }
  let lo = Infinity, hi = -Infinity, inside = 0
  for (const i of ids) { const x = u(i); if (x < lo) lo = x; if (x > hi) hi = x }
  for (const i of all) if (!metal[i]) { const x = u(i); if (x > lo + 0.3 && x < hi - 0.3) inside++ }
  if (inside < 0.1 * ids.length) mark.set(metal)
}

/** Splits the system into the surface and the molecules on it. */
export function planAdsorption(sys: System, pos: ArrayLike<number>, cell: Cell | null, o: Pick<AdsorptionOptions, 'surface'>, bonds: Uint32Array = findBonds(pos, sys.symbols, cell)): Plan {
  if (!cell) throw new NoSurface('Adsorption needs the unit cell. This file has none.')
  const { n, symbols } = sys, notes: string[] = []
  // Neighbour lists in one array.
  const first = new Uint32Array(n + 1)
  for (const i of bonds) first[i + 1]++
  for (let i = 0; i < n; i++) first[i + 1] += first[i]
  const fill = first.slice(), nb = new Uint32Array(bonds.length)
  for (let k = 0; k < bonds.length; k += 2) { nb[fill[bonds[k]]++] = bonds[k + 1]; nb[fill[bonds[k + 1]]++] = bonds[k] }

  const isSurface = new Uint8Array(n)
  if (o.surface === 'auto') { sheets(pos, cell, first, nb, isSurface); bareMetal(symbols, pos, cell, isSurface) }
  else {
    const [all, want] = 'elements' in o.surface ? [symbols, o.surface.elements] : [sys.resnames ?? [], o.surface.resnames]
    for (let i = 0; i < n; i++) if (want.includes(all[i])) isSurface[i] = 1
  }
  const ids = listed(isSurface)
  if (!ids.length) throw new NoSurface(o.surface === 'auto' ? 'No atoms are bonded into an endless sheet or solid, so there is no surface to find. Name its elements instead.' : 'No atom fits the choice of surface.')

  const { axis, gap } = openAxis(pos, ids, cell)
  if (gap < 4) throw new NoSurface('The surface atoms fill the cell in all directions, so there is no free face.')
  const { top, bottom, loose } = faces(pos, ids, along(cell, axis)), { uneven, depth } = relief(symbols, pos, ids, cell, axis, top, bottom)

  // Everything else falls into molecules. Bonds to the surface do not count.
  const moleculeOf = new Int32Array(n).fill(-1), start = [0], atoms: number[] = [], parent: number[] = [], groups = new Map<string, number[]>()
  for (let i = 0; i < n; i++) {
    if (isSurface[i] || moleculeOf[i] >= 0) continue
    const m = start.length - 1, from = atoms.length
    moleculeOf[i] = m; atoms.push(i); parent.push(from)
    for (let q = from; q < atoms.length; q++) for (let s = first[atoms[q]]; s < first[atoms[q] + 1]; s++) {
      const j = nb[s]
      if (!isSurface[j] && moleculeOf[j] < 0) { moleculeOf[j] = m; atoms.push(j); parent.push(q) }
    }
    start.push(atoms.length)
    const f = formula(atoms.slice(from).map(a => symbols[a])), g = groups.get(f)
    if (g) g.push(m); else groups.set(f, [m])
  }
  if (!groups.size) throw new NoSurface('Every atom belongs to the surface. If molecules are bonded to it in the first frame, name the elements of the surface.')
  // Two water molecules that touch in the first frame look like one, so everything made of H and O counts as water here.
  const wet = (f: string) => +/^(H\d*)?(O\d*)?$/.test(f)
  const species = [...groups].map(([formula, ids]) => ({ formula, ids })).sort((a, b) => wet(a.formula) - wet(b.formula) || b.ids.length - a.ids.length)
  return { surface: { atoms: ids, axis, top, bottom, uneven, depth }, start: Uint32Array.from(start), atoms: Uint32Array.from(atoms), parent: Uint32Array.from(parent), moleculeOf, species, notes, loose }
}

/** Marks the atoms of every bonded group that meets its own periodic copy in at least two directions. */
function sheets(pos: ArrayLike<number>, cell: Cell, first: Uint32Array, nb: Uint32Array, mark: Uint8Array): void {
  const n = first.length - 1, v = invert(cell.m), mi = minImage(cell), d = [0, 0, 0], seen = new Uint8Array(n), image = new Int32Array(3 * n)
  for (let r = 0; r < n; r++) {
    if (seen[r]) continue
    const group = [r]
    let loops: number[][] = []
    seen[r] = 1
    for (let q = 0; q < group.length; q++) for (let s = first[group[q]]; s < first[group[q] + 1]; s++) {
      const [i, j] = [group[q], nb[s]]
      const raw = [0, 1, 2].map(k => pos[3 * j + k] - pos[3 * i + k])
      for (let k = 0; k < 3; k++) d[k] = raw[k]
      mi(d)
      const [x, y, z] = [d[0] - raw[0], d[1] - raw[1], d[2] - raw[2]]
      const im = [0, 1, 2].map(k => image[3 * i + k] + Math.round(x * v[k] + y * v[3 + k] + z * v[6 + k]))
      if (!seen[j]) { seen[j] = 1; group.push(j); for (let k = 0; k < 3; k++) image[3 * j + k] = im[k] }
      else if (loops.length < 2) {
        const l = im.map((c, k) => c - image[3 * j + k])
        // A second loop counts only if it is not parallel to the first.
        if (l.some(Boolean) && (!loops.length || [0, 1, 2].some(k => l[k] * loops[0][(k + 1) % 3] !== l[(k + 1) % 3] * loops[0][k]))) loops = [...loops, l]
      }
    }
    if (loops.length > 1) for (const i of group) mark[i] = 1
  }
}

/** The outermost layer of each face: from the outermost atom inwards until a gap of 0.6 Å, and at most 1.5 Å deep. */
function faces(pos: ArrayLike<number>, ids: Uint32Array, a: ReturnType<typeof along>): { top: Uint32Array; bottom: Uint32Array; loose: [number, number] } {
  const o = a.pbc ? emptiest(pos, ids, a).mid : 0
  const q = Array.from(ids, i => { const s = a.at(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]) - o; return { i, u: a.pbc ? wrap(s, a.L) : s } }).sort((x, y) => x.u - y.u)
  const side = (sign: 1 | -1): { layer: Uint32Array; out: number } => {
    const s = sign > 0 ? [...q].reverse() : q, layers: number[][] = []
    let edge = NaN, last = NaN
    for (const { i, u } of s) {
      if (!(Math.abs(u - last) <= 0.6 && Math.abs(u - edge) <= 1.5)) { layers.push([]); edge = u }
      layers[layers.length - 1].push(i); last = u
    }
    // Single atoms that stick out are not the surface plane.
    const most = layers.reduce((m, l) => Math.max(m, l.length), 0), k = layers.findIndex(l => l.length >= most * 0.1)
    return { layer: Uint32Array.from(layers[k]), out: layers.slice(0, k).flat().length }
  }
  const [t, b] = [side(1), side(-1)]
  return { top: t.layer, bottom: b.layer, loose: [t.out, b.out] }
}

/** Compares both faces with the planes of their reference layers, on a grid of points: every point has the height of the outermost atom above it. */
function relief(symbols: string[], pos: ArrayLike<number>, ids: Uint32Array, cell: Cell, axis: number, top: Uint32Array, bottom: Uint32Array): Pick<Surface, 'uneven' | 'depth'> {
  const a = along(cell, axis), o = a.pbc ? emptiest(pos, ids, a).mid : 0, m = cell.m, [p, q] = [0, 1, 2].filter(k => k !== axis)
  const row = (k: number) => [m[3 * k], m[3 * k + 1], m[3 * k + 2]], [A, B, C] = [row(p), row(q), row(axis)]
  // In the plane, atoms are placed by the two other cell vectors, after a shift that keeps the slab whole in a skewed cell.
  const flat = Float64Array.from([...A, ...B, ...a.n]), v = invert(flat), w = cellWidths(flat), P = Math.max(4, Math.ceil(w[0] / 0.7)), Q = Math.max(4, Math.ceil(w[1] / 0.7))
  const hi = new Float64Array(P * Q).fill(-Infinity), lo = new Float64Array(P * Q).fill(Infinity)
  const place = (i: number) => {
    const s = a.at(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]) - o, k = a.pbc ? Math.floor(s / a.L) : 0, r = [0, 1, 2].map(c => pos[3 * i + c] - k * C[c])
    return { u: s - k * a.L, f: [0, 1].map(c => r[0] * v[c] + r[1] * v[3 + c] + r[2] * v[6 + c]) }
  }
  for (const i of ids) {
    const { u, f } = place(i), R = Math.max(2.2, 1.6 * covalentRadius(symbols[i])), x = f[0] * P, y = f[1] * Q, dx = (R / w[0]) * P, dy = (R / w[1]) * Q
    for (let g = Math.ceil(x - dx); g <= x + dx; g++) for (let h = Math.ceil(y - dy); h <= y + dy; h++) {
      const [s, t] = [(g - x) / P, (h - y) / Q]
      if ((s * A[0] + t * B[0]) ** 2 + (s * A[1] + t * B[1]) ** 2 + (s * A[2] + t * B[2]) ** 2 > R * R) continue
      const c = wrap(g, P) * Q + wrap(h, Q)
      if (u > hi[c]) hi[c] = u
      if (u < lo[c]) lo[c] = u
    }
  }
  const mean = (l: Uint32Array) => l.reduce((s, i) => s + place(i).u, 0) / l.length, [zt, zb] = [mean(top), mean(bottom)]
  const share = (h: Float64Array, z: number) => h.reduce((s, u) => s + +!(Math.abs(u - z) <= OFF), 0) / h.length
  return { uneven: [share(hi, zt), share(lo, zb)], depth: [zt - hi.reduce((x, y) => Math.min(x, y), Infinity), lo.reduce((x, y) => Math.max(x, y), -Infinity) - zb] }
}

/** Eigenvectors of the spread of points about their centre, longest first, with their eigenvalues. */
export function principalAxes(p: ArrayLike<number>, n: number): { values: number[]; vectors: number[][] } {
  const c = [0, 0, 0], a = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k] += p[3 * i + k] / n
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) a[k][l] += ((p[3 * i + k] - c[k]) * (p[3 * i + l] - c[l])) / n
  // Jacobi rotations: a few sweeps are exact to rounding for 3 × 3.
  for (let sweep = 0; sweep < 12; sweep++) {
    if (Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]) < 1e-12) break
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[i][j]) < 1e-15) continue
      const t0 = (a[j][j] - a[i][i]) / (2 * a[i][j]), t = (t0 < 0 ? -1 : 1) / (Math.abs(t0) + Math.hypot(t0, 1)), co = 1 / Math.hypot(t, 1), si = t * co
      for (let k = 0; k < 3; k++) { const [x, y] = [a[k][i], a[k][j]]; a[k][i] = co * x - si * y; a[k][j] = si * x + co * y }
      for (let k = 0; k < 3; k++) { const [x, y] = [a[i][k], a[j][k]]; a[i][k] = co * x - si * y; a[j][k] = si * x + co * y }
      for (let k = 0; k < 3; k++) { const [x, y] = [v[k][i], v[k][j]]; v[k][i] = co * x - si * y; v[k][j] = si * x + co * y }
    }
  }
  const order = [0, 1, 2].sort((x, y) => a[y][y] - a[x][x])
  return { values: order.map(k => a[k][k]), vectors: order.map(k => [v[0][k], v[1][k], v[2][k]]) }
}

export type Adsorption = {
  options: AdsorptionOptions
  species: string
  molecules: number
  others: string[]
  frames: number
  /** Lower edge and number of the height bins, each DZ wide. */
  low: number
  bins: number
  /** Molecules of the species per frame and height bin, row by row. */
  counts: Uint16Array
  /** Molecules per nm³ at each height, averaged over the faces and over the frames from options.start. */
  density: { formula: string; rho: Float64Array }[]
  /** Counts per height bin and angle bin, over the same frames. */
  tilt: { counts: Float64Array; bins: number; max: 90 | 180; what: string; flat: 0 | 90 | null } | null
  tracks: { atom: number; atoms: number[]; label: string; height: Float64Array }[]
  /** Mean area of one face in nm², and how many faces are measured. */
  area: number
  sides: 1 | 2
  /** How the heights were measured. */
  method: 'plane' | 'nearest'
  /** Largest share of a measured face, in the first frame, that is more than 1 Å off the plane of its outermost layer. */
  uneven: number
  /** With method 'nearest': the space at each distance in nm³, over all measured faces, scaled to `area`. */
  space: Float64Array | null
  /** How far the atoms of the reference layer lie from their mean height, in Å (standard deviation). */
  roughness: number
  referenceAtoms: [number, number]
  notes: string[]
}

/** Adds up the adsorption figures one frame at a time. Only the histograms are kept, so the length of the trajectory does not matter. */
export class AdsorptionAnalyzer {
  readonly plan: Plan
  private sys: System
  private o: AdsorptionOptions
  private main: Species
  private axis: Axis | null
  private bins: number
  private counts: Uint16Array
  private profile: Float64Array[]
  private tilt: Float64Array
  private tracks: { atom: number; m: number; height: Float64Array }[]
  private mass: Float64Array
  private xyz: Float64Array
  private seen = 0
  private averaged = 0
  private area = 0
  private rough = 0
  private notes: string[]
  private cell: Cell | null = null
  private mi: MinImage = () => {}
  private method: 'plane' | 'nearest'
  private uneven: number
  private space: Float64Array | null = null
  private area0: number
  private calm = 0
  private change = 0

  constructor(sys: System, first: Pick<Frame, 'pos' | 'cell'>, frameCount: number, options: Partial<AdsorptionOptions> = {}, plan?: Plan) {
    const o = (this.o = { ...ADSORPTION_DEFAULTS, ...options })
    this.sys = sys
    const p = (this.plan = plan ?? planAdsorption(sys, first.pos, first.cell, o))
    const faces = o.sides === 'both' ? [0, 1] : [o.sides === 'top' ? 0 : 1]
    this.uneven = Math.max(...faces.map(k => p.surface.uneven[k]))
    this.method = o.height === 'auto' ? (this.uneven > FLAT ? 'nearest' : 'plane') : o.height
    this.notes = [...p.notes]
    for (const k of faces) if (p.loose[k]) {
      const name = ['top', 'bottom'][k]
      if (this.method === 'plane') this.notes.push(`${p.loose[k]} surface atoms stick out of the ${name} face and are not used as its reference.`)
      else if (o.surface === 'auto' && !p.surface.atoms.every(i => isMetal(sys.symbols[i]))) this.notes.push(`${p.loose[k]} atoms that stick out of the ${name} face are taken for a part of the surface. If they are adsorbed molecules, name the elements of the surface.`)
    }
    if (this.method === 'plane' && this.uneven > FLAT) this.notes.push(`The surface is not flat: ${(100 * this.uneven).toFixed(0)}% of its area is more than 1 Å off the plane that heights are measured from. Heights, density, adsorbed count and tilt are not reliable there. Use height "nearest".`)
    const main = o.species === undefined ? p.species[0] : p.species.find(s => s.formula === o.species)
    if (!main) throw new Error(`No molecule ${o.species} outside the surface. There are ${p.species.slice(0, 12).map(s => s.formula).join(', ')}.`)
    this.main = main
    this.mass = Float64Array.from(sys.symbols, atomicMass)
    let longest = 1
    for (let m = 0; m + 1 < p.start.length; m++) longest = Math.max(longest, p.start[m + 1] - p.start[m])
    this.xyz = new Float64Array(3 * longest)
    if (!(o.start >= 0 && o.start < frameCount)) throw new Error(`The averages start at frame ${o.start}, but there are ${frameCount} frames.`)
    if (o.stop !== undefined && !(o.stop > o.start)) throw new Error(`The averages end at frame ${o.stop}, before they start.`)
    const g = this.reference(first.pos, first.cell!)
    // Between two faces, no molecule is farther from the nearer one than half the gap.
    const free = g.a.pbc ? (g.a.L - (g.top - g.bottom)) / (o.sides === 'both' ? 2 : 1) : HIGH
    this.calm = Math.sqrt(g.spread)
    this.area0 = cellVolume(first.cell!.m) / g.a.L / 100
    if (this.method === 'nearest') { this.space = this.volumes(first.pos, first.cell!, g); this.bins = this.space.length }
    else this.bins = Math.max(10, Math.floor((Math.min(HIGH, free) - LOW) / DZ + 1e-6))
    this.counts = new Uint16Array(this.bins * frameCount)
    this.profile = p.species.slice(0, 4).map(() => new Float64Array(this.bins))
    if (!p.species.slice(0, 4).includes(main)) this.profile.push(new Float64Array(this.bins))
    this.axis = this.chooseAxis(first.pos, first.cell!)
    this.tilt = new Float64Array(this.bins * THETA)
    this.tracks = o.track.map(atom => {
      const m = p.moleculeOf[atom] ?? -1
      if (m < 0) throw new Error(`Atom ${atom} is not part of a molecule on the surface.`)
      return { atom, m, height: new Float64Array(frameCount).fill(NaN) }
    })
  }

  /** The space at each distance from the surface in the first frame, in nm³, from points spread evenly outside the slab. Around a step it is not simply area × thickness. */
  private volumes(pos: ArrayLike<number>, cell: Cell, g: ReturnType<AdsorptionAnalyzer['reference']>): Float64Array {
    const { a, o } = g, s = this.plan.surface, near = new NearestAtom(pos, s.atoms, cell, s.axis), [p, q] = [0, 1, 2].filter(k => k !== s.axis), m = cell.m
    let lo = Infinity, hi = -Infinity
    for (const i of s.atoms) { const x = a.at(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]) - o, u = a.pbc ? wrap(x, a.L) : x; lo = Math.min(lo, u); hi = Math.max(hi, u) }
    // Space under the lowest open point of a face is inside the solid. With a hole through the slab, all of it is open.
    const mid = (lo + hi) / 2, top = Math.max(mid, g.top - s.depth[0]), bottom = Math.min(mid, g.bottom + s.depth[1])
    const up = hi + REACH - top, down = bottom - lo + REACH, gap = a.pbc ? a.L + bottom - top : Infinity, whole = gap <= up + down, len = whole ? gap : up + down
    // Columns of points along the normal, spread evenly over the face and each with its own offset, count the space with little noise.
    const K = 300, N = Math.ceil(len / DZ), out = new Float64Array(Math.round((REACH - LOW) / DZ)), each = ((cellVolume(m) / a.L) * len) / (K * N) / 1000
    for (let i = 0; i < K * N; i++) {
      const c = Math.floor(i / N), [x, y, t] = [c * 0.7548776662466927, c * 0.5698402909980532, c * 0.6180339887498949].map(v => v - Math.floor(v)), h = ((i % N) + t) * (len / N), u = whole || h < up ? top + h : bottom - (h - up)
      if (!this.facing(u, g)) continue
      const d = near.distance(x * m[3 * p] + y * m[3 * q] + (o + u) * a.n[0], x * m[3 * p + 1] + y * m[3 * q + 1] + (o + u) * a.n[1], x * m[3 * p + 2] + y * m[3 * q + 2] + (o + u) * a.n[2], REACH)
      if (d < REACH) out[Math.floor((d - LOW) / DZ)] += each
    }
    let end = out.length
    while (end > 20 && !out[end - 1]) end--
    return out.slice(0, end)
  }
  /** Whether a place along the normal belongs to a measured face. The middles of the slab and of the gap divide the two. */
  private facing(u: number, g: { a: { L: number; pbc: boolean }; top: number; bottom: number }): boolean {
    if (this.o.sides === 'both') return true
    const x = u - (g.top + g.bottom) / 2, isTop = g.a.pbc ? wrap(x, g.a.L) < g.a.L / 2 : x > 0
    return isTop === (this.o.sides === 'top')
  }

  private shown(): Species[] {
    const s = this.plan.species.slice(0, 4)
    return s.includes(this.main) ? s : [...s, this.main]
  }

  private reference(pos: ArrayLike<number>, cell: Cell): { a: ReturnType<typeof along>; o: number; top: number; bottom: number; spread: number } {
    const s = this.plan.surface, a = along(cell, s.axis), o = a.pbc ? emptiest(pos, s.atoms, a).mid : 0
    let spread = 0
    const mean = (ids: Uint32Array): number => {
      let sum = 0, sq = 0
      for (const i of ids) { const q = a.at(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]) - o, u = a.pbc ? wrap(q, a.L) : q; sum += u; sq += u * u }
      const m = sum / ids.length
      spread += Math.max(0, sq / ids.length - m * m) / 2
      return m
    }
    const top = mean(s.top), bottom = mean(s.bottom)
    return { a, o, top, bottom, spread }
  }

  /** Puts the atoms of a molecule next to each other across the boundaries, in this.xyz. Returns how many there are. */
  private whole(m: number, pos: ArrayLike<number>): number {
    const { start, atoms, parent } = this.plan, s = start[m], n = start[m + 1] - s, x = this.xyz, d = [0, 0, 0]
    for (let k = 0; k < 3; k++) x[k] = pos[3 * atoms[s] + k]
    for (let q = 1; q < n; q++) {
      const [i, j, up] = [atoms[parent[s + q]], atoms[s + q], parent[s + q] - s]
      for (let k = 0; k < 3; k++) d[k] = pos[3 * j + k] - pos[3 * i + k]
      this.mi(d)
      for (let k = 0; k < 3; k++) x[3 * q + k] = x[3 * up + k] + d[k]
    }
    return n
  }

  private chooseAxis(pos: ArrayLike<number>, cell: Cell): Axis | null {
    const want = this.o.axis, { start, atoms } = this.plan, m0 = this.main.ids[0], n = start[m0 + 1] - start[m0]
    if (typeof want === 'object') {
      const all = [...want.from, ...want.to]
      if (all.some(i => i >= n)) throw new Error(`axis: ${this.main.formula} has ${n} atoms, numbered from 0 within the molecule.`)
      const el = (m: number) => Array.from(atoms.subarray(start[m], start[m + 1])).sort((a, b) => a - b).map(i => this.sys.symbols[i]), e0 = el(m0).join()
      if (this.main.ids.some(m => el(m).join() !== e0)) throw new Error(`axis: the atoms of ${this.main.formula} do not come in the same order in every molecule.`)
      const name = (l: number[]) => l.map(i => el(m0)[i] + i).join(',')
      return { kind: 'atoms', atoms: want, polar: true, what: `${name(want.from)}→${name(want.to)} vector` }
    }
    if (n < 2) return null
    if (want === 'long') return { kind: 'long', polar: false, what: 'long axis' }
    if (want === 'normal') return { kind: 'normal', polar: false, what: 'molecular plane normal' }
    if (this.main.formula === 'H2O') {
      const ids = Array.from(atoms.subarray(start[m0], start[m0 + 1])).sort((a, b) => a - b), o = ids.findIndex(i => this.sys.symbols[i] === 'O')
      return { kind: 'atoms', atoms: { from: [o], to: [0, 1, 2].filter(i => i !== o) }, polar: true, what: 'dipole' }
    }
    this.mi = minImage((this.cell = cell))
    const l = [0, 0, 0], some = this.main.ids.slice(0, 50)
    for (const m of some) principalAxes(this.xyz, this.whole(m, pos)).values.forEach((v, k) => { l[k] += v })
    if (l[0] > 4 * l[1]) return { kind: 'long', polar: false, what: 'long axis' }
    if (l[1] > 4 * l[2]) return { kind: 'normal', polar: false, what: 'molecular plane normal' }
    if (l[0] > 1.5 * l[1]) return { kind: 'long', polar: false, what: 'long axis' }
    return null
  }

  /** Frames must come in order from the first. */
  add({ pos, cell }: Pick<Frame, 'pos' | 'cell'>): void {
    if (!cell) throw new Error(`Frame ${this.seen} has no unit cell, which adsorption needs.`)
    const f = this.seen, { o, plan, bins } = this
    if ((f + 1) * bins > this.counts.length) throw new Error('More frames came than were announced.')
    if (cell !== this.cell) this.mi = minImage((this.cell = cell))
    const g = this.reference(pos, cell), { L, pbc, n, at } = g.a, thick = g.top - g.bottom
    this.rough += g.spread
    this.change = Math.max(this.change, Math.abs(Math.sqrt(g.spread) - this.calm))
    const near = this.method === 'nearest' ? new NearestAtom(pos, plan.surface.atoms, cell, plan.surface.axis) : null, reach = LOW + bins * DZ
    const average = f >= o.start && f < (o.stop ?? Infinity)
    let sign = 1
    const height = (m: number): number => {
      const k = this.whole(m, pos), x = this.xyz, s = plan.start[m]
      let X = 0, Y = 0, Z = 0, W = 0
      for (let q = 0; q < k; q++) { const w = this.mass[plan.atoms[s + q]]; X += w * x[3 * q]; Y += w * x[3 * q + 1]; Z += w * x[3 * q + 2]; W += w }
      if (near) return this.facing(at(X / W, Y / W, Z / W) - g.o, g) ? near.distance(X / W, Y / W, Z / W, reach, true) : Infinity
      let u = at(X / W, Y / W, Z / W) - g.o - g.bottom
      if (pbc) u = wrap(u, L)
      // u runs from the bottom face through the slab and the free space to the next bottom face. Negative heights are inside the slab.
      const up = u - thick, down = pbc && up > 0 ? L - u : -u
      const isTop = o.sides === 'both' ? (pbc && up > 0 ? up < down : up > down) : o.sides === 'top'
      sign = isTop ? 1 : -1
      return isTop ? up : down
    }
    const binOf = (h: number) => Math.max(0, Math.floor((h - LOW) / DZ))
    this.shown().forEach((sp, j) => {
      const main = sp === this.main
      if (!main && !average) return
      for (const m of sp.ids) {
        const h = height(m), b = binOf(h)
        if (b >= bins) continue
        if (main) this.counts[f * bins + b]++
        if (!average) continue
        this.profile[j][b]++
        if (main && this.axis) { const t = this.angle(m, near ? near.normal : n, sign); if (Number.isFinite(t)) this.tilt[b * THETA + Math.min(THETA - 1, Math.floor((t / (this.axis.polar ? 180 : 90)) * THETA))]++ }
      }
    })
    for (const t of this.tracks) { const h = height(t.m); t.height[f] = h < Infinity ? h : NaN }
    if (average) { this.averaged++; this.area += cellVolume(cell.m) / L / 100 }
    this.seen++
  }

  /** Angle between the axis of the molecule now in this.xyz and the outward normal, in degrees. */
  private angle(m: number, n: number[], sign: number): number {
    const { start, atoms } = this.plan, x = this.xyz, s = start[m], k = start[m + 1] - s, a = this.axis!
    let v: number[]
    if (a.kind === 'atoms') {
      // Atoms are stored in bond order; the axis counts them in file order.
      const order = Array.from({ length: k }, (_, q) => q).sort((p, q) => atoms[s + p] - atoms[s + q])
      const mid = (l: number[], c: number) => l.reduce((t, i) => t + x[3 * order[i] + c], 0) / l.length
      v = [0, 1, 2].map(c => mid(a.atoms!.to, c) - mid(a.atoms!.from, c))
    } else v = principalAxes(x, k).vectors[a.kind === 'long' ? 0 : 2]
    const c = (sign * (v[0] * n[0] + v[1] * n[1] + v[2] * n[2])) / Math.hypot(...v)
    return (Math.acos(Math.min(1, Math.max(-1, a.polar ? c : Math.abs(c)))) * 180) / Math.PI
  }

  /** The result of all frames so far. */
  result(): Adsorption {
    const { o, bins } = this, sides = o.sides === 'both' ? 2 : 1, area = this.area / Math.max(1, this.averaged)
    // Å × nm² to nm³.
    const times = Math.max(1, this.averaged), volume = area * sides * (DZ / 10) * times, s = this.plan.surface, notes = [...this.notes]
    // The cell may breathe; the shape of the surface is that of the first frame.
    const space = this.space && this.space.map(v => (v * area) / this.area0)
    const rho = space ? (v: number, b: number) => (space[b] ? v / space[b] / times : 0) : (v: number) => v / volume, roughness = Math.sqrt(this.rough / Math.max(1, this.seen))
    if (this.method === 'plane' && this.uneven <= FLAT && roughness > 0.5) notes.push(`The outermost layer spreads by ${roughness.toFixed(1)} Å around its mean plane, so heights are uncertain by about as much. Height "nearest" follows the surface.`)
    if (this.method === 'nearest' && this.change > 0.5) notes.push('The surface changes its shape during the run. Distances follow it, but the density is divided by the space around the surface of the first frame.')
    return {
      options: o, species: this.main.formula, molecules: this.main.ids.length, others: this.plan.species.map(q => q.formula), frames: this.seen, low: LOW, bins,
      counts: this.counts.subarray(0, this.seen * bins),
      density: this.shown().map((q, j) => ({ formula: q.formula, rho: this.profile[j].map(rho) })).sort((a, b) => +(b.formula === this.main.formula) - +(a.formula === this.main.formula)),
      tilt: this.axis && { counts: this.tilt.slice(), bins: THETA, max: this.axis.polar ? 180 : 90, what: this.axis.what, flat: this.axis.kind === 'long' ? 90 : this.axis.kind === 'normal' ? 0 : null },
      tracks: this.tracks.map(t => ({ atom: t.atom, atoms: Array.from(this.plan.atoms.subarray(this.plan.start[t.m], this.plan.start[t.m + 1])), label: `${this.sys.symbols[t.atom]}(${t.atom})`, height: t.height.slice(0, this.seen) })),
      area, sides, method: this.method, uneven: this.uneven, space, roughness, referenceAtoms: [s.top.length, s.bottom.length], notes,
    }
  }
}

/** Analyses a whole trajectory in one pass. onProgress gets 0…1 and may pause, so a page can stay responsive. */
export async function adsorption(s: FrameSource, options: Partial<AdsorptionOptions> = {}, onProgress?: (done: number) => void | Promise<void>, plan?: Plan): Promise<Adsorption> {
  const a = new AdsorptionAnalyzer(s, await s.read(0), s.length, options, plan)
  for await (const f of frames(s)) { a.add(f); await onProgress?.((f.index + 1) / s.length) }
  return a.result()
}

/** The same for a trajectory in memory, without waiting. */
export function adsorptionOf(t: Trajectory, options: Partial<AdsorptionOptions> = {}, plan?: Plan): Adsorption {
  const a = new AdsorptionAnalyzer(t, { pos: t.frames[0], cell: t.cells[0] }, t.frames.length, options, plan)
  t.frames.forEach((pos, i) => a.add({ pos, cell: t.cells[i] }))
  return a.result()
}

export type Adsorbed = {
  cutoff: number
  /** False when the cutoff was given. */
  auto: boolean
  /** Adsorbed molecules in every frame. */
  count: Float64Array
  /** Mean and standard deviation over the averaged frames. */
  mean: number
  sd: number
  /** Standard error of the mean from block averages, or null when the count stays correlated for too long. */
  error: number | null
  /** Molecules per nm² of one face. */
  coverage: number
  /** The mean count if the cutoff were 0.5 Å shorter or longer. */
  range: [number, number]
  /** Probability of each angle divided by that of a random orientation, or null without an axis or molecules. */
  tilt: Float64Array | null
}

/** Applies a height cutoff to the histograms, without going through the trajectory again. */
export function adsorbed(a: Adsorption, cutoff: AdsorptionOptions['cutoff'] = a.options.cutoff): Adsorbed {
  const auto = cutoff === 'auto', c = auto ? firstLayerEnd(a) : a.method === 'nearest' ? Math.min(cutoff, +(a.low + a.bins * DZ).toFixed(1)) : cutoff
  const upto = (z: number) => Math.max(0, Math.min(a.bins, Math.round((z - a.low) / DZ)))
  const count = (z: number) => { const out = new Float64Array(a.frames), e = upto(z); for (let f = 0; f < a.frames; f++) for (let b = 0; b < e; b++) out[f] += a.counts[f * a.bins + b]; return out }
  const n = count(c), from = a.options.start, to = Math.min(a.frames, a.options.stop ?? Infinity), k = Math.max(1, to - from)
  const mean = (v: Float64Array) => v.subarray(from, to).reduce((s, x) => s + x, 0) / k, m = mean(n)
  let tilt: Float64Array | null = null
  if (a.tilt) {
    const { bins, counts, max } = a.tilt, h = new Float64Array(bins), rad = (Math.PI * max) / 180
    for (let b = 0; b < upto(c); b++) for (let t = 0; t < bins; t++) h[t] += counts[b * bins + t]
    const sum = h.reduce((s, x) => s + x, 0)
    // A random direction points sideways more often than up: its share of a band is the band's area on the sphere.
    if (sum) tilt = h.map((v, t) => v / sum / ((Math.cos((t / bins) * rad) - Math.cos(((t + 1) / bins) * rad)) / (max === 180 ? 2 : 1)))
  }
  return { cutoff: c, auto, count: n, mean: m, sd: Math.sqrt(n.subarray(from, to).reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, k - 1)), error: blockError(n.subarray(from, to)), coverage: m / a.area / a.sides, range: [mean(count(c - 0.5)), mean(count(c + 0.5))], tilt }
}

/**
 * The end of the first layer: where the density has fallen 90 % of the way from the first peak to the valley behind it.
 * This also works for a gas, which has no minimum there but a long flat tail. 5 Å when there is no layer.
 */
function firstLayerEnd(a: Adsorption): number {
  const r = a.density[0].rho, sigma = 0.2 / DZ
  const s = r.map((_, i) => { let v = 0, w = 0; for (let k = -6; k <= 6; k++) if (r[i + k] !== undefined) { const g = Math.exp(-(k * k) / (2 * sigma * sigma)); v += g * r[i + k]; w += g } return v / w })
  const at = (z: number) => Math.min(a.bins, Math.round((z - a.low) / DZ)), end = at(10)
  const top = s.subarray(0, end).reduce((m, v) => Math.max(m, v), 0)
  if (!top) return 5
  let p = 0
  while (p < end && !(s[p] >= 0.3 * top && s[p] >= (s[p + 1] ?? 0))) p++
  // The valley ends where the density climbs again, which is the next layer.
  let low = p, stop = p
  for (; stop < end; stop++) { if (s[stop] < s[low]) low = stop; if (s[stop] > s[low] + 0.1 * top) break }
  let e = p
  while (s[e] > s[low] + 0.1 * (s[p] - s[low])) e++
  return e - p < 3 || s[low] > 0.8 * s[p] ? 5 : +(a.low + (e + 0.5) * DZ).toFixed(1)
}
