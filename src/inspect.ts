import type { Cell, Kind, Measurement } from './core/types.ts'
import { findBonds } from './core/bonds.ts'
import { cellVolume, minImage, type MinImage } from './core/cell.ts'
import { chain, checkAtoms, kindOf, value } from './core/measure.ts'
import { formula, molecules } from './core/molecules.ts'
import { frameIndices, type Frame, type FrameRange, type FrameSource } from './core/source.ts'
import { summary } from './core/stats.ts'

const ASCII_UNIT: Record<Kind, string> = { distance: 'angstrom', angle: 'deg', dihedral: 'deg' }
const round = (v: number, d = 4) => +v.toFixed(d)
/** Times are often stored with 32 bits, which leaves about 7 digits. */
const ps = (v: number) => +v.toPrecision(7)

/** What names the atoms: a source, a trajectory in memory or a topology. */
export type Atoms = { n: number; symbols: string[]; names?: string[]; resnames?: string[] }
/** Bonds and molecules as they are in one frame. */
export type Bonding = { bonds: Uint32Array; molecule: Int32Array; count: number }
export function bonding(a: Atoms, f: { pos: Float32Array; cell: Cell | null }): Bonding {
  const bonds = findBonds(f.pos, a.symbols, f.cell)
  const { of, count } = molecules(a.n, bonds)
  return { bonds, molecule: of, count }
}

/**
 * Names from another file fit any trajectory with as many atoms, also in a different order. A hydrogen has one bond, so if many have
 * none or several, the names are probably on the wrong atoms.
 */
export function checkNames(a: Atoms, { bonds }: Bonding): { result: string; suspicious: boolean } {
  const degree = new Uint32Array(a.n)
  for (const i of bonds) degree[i]++
  let all = 0, good = 0
  a.symbols.forEach((s, i) => { if (s === 'H') { all++; if (degree[i] === 1) good++ } })
  if (!all) return { result: 'only the number of atoms could be compared, because there are no hydrogens', suspicious: false }
  return { result: `the number of atoms agrees, and ${good} of ${all} hydrogens have exactly one bond in frame 0`, suspicious: good < 0.95 * all }
}
export const NAMES_WARNING = 'Many hydrogens do not have exactly one bond in frame 0. The atom names may belong to a different order of atoms, and then every index means the wrong atom.'

const SAMPLES = 10
const sameCell = (a: Cell | null, b: Cell | null) => a === b || (!!a && !!b && a.m.every((x, k) => x === b.m[k]) && a.pbc.every((x, k) => x === b.pbc[k]))

/** What a trajectory contains, as plain JSON data. Looks at up to 10 frames from the first to the last, so that a large file takes no longer. */
export async function describe(s: FrameSource, first?: Frame, top?: Bonding) {
  first ??= await s.read(0)
  top ??= bonding(s, first)
  const looked = [...new Set(Array.from({ length: SAMPLES }, (_, i) => Math.round((i * (s.length - 1)) / (SAMPLES - 1))))]
  const cells: (Cell | null)[] = [], times: (number | undefined)[] = []
  for (const i of looked) { const f = i ? await s.read(i) : first; cells.push(f.cell); times.push(f.time) }
  const elements: Record<string, number> = {}
  for (const e of s.symbols) elements[e] = (elements[e] ?? 0) + 1
  const members: number[][] = Array.from({ length: top.count }, () => [])
  top.molecule.forEach((m, i) => members[m].push(i))
  const kinds = new Map<string, { formula: string; count: number; atomsEach: number; firstMolecule: number; firstAtoms: number[] }>()
  members.forEach((atoms, m) => {
    const f = formula(atoms.map(i => s.symbols[i]))
    const k = kinds.get(f)
    if (k) k.count++
    else kinds.set(f, { formula: f, count: 1, atomsEach: atoms.length, firstMolecule: m, firstAtoms: atoms.slice(0, 5) })
  })
  const c = first.cell, periodic = periodicity(cells.filter(Boolean).length, cells.length)
  const notes: string[] = [...s.warnings]
  if (periodic === 'no') notes.push('The file has no unit cell, so distances are not wrapped. If the simulation was periodic, a molecule cut by the boundary gives wrong values.')
  if (periodic === 'some frames') notes.push('Only some frames have a unit cell. Frames without one are not wrapped.')
  let cell = null
  if (c) {
    const v = [0, 3, 6].map(k => Array.from(c.m.subarray(k, k + 3)))
    const len = v.map(a => Math.hypot(...a))
    const angle = (i: number, j: number) => round((Math.acos(Math.max(-1, Math.min(1, v[i].reduce((q, x, k) => q + x * v[j][k], 0) / len[i] / len[j]))) * 180) / Math.PI)
    cell = { vectors: v, lengths: len.map(l => round(l)), angles: [angle(1, 2), angle(0, 2), angle(0, 1)], volume: round(cellVolume(c.m)), pbc: c.pbc, constant: cells.every(d => sameCell(d, c)) }
  }
  let time = null
  if (times.every(t => t !== undefined)) {
    const ts = times as number[], per = ts.length > 1 ? (ts.at(-1)! - ts[0]) / (looked.at(-1)! - looked[0]) : 0
    const even = per > 0 && ts.every((t, i) => Math.abs(t - ts[0] - per * looked[i]) <= 1e-3 * per + 1e-6 * Math.abs(t))
    time = { unit: 'ps', first: ps(ts[0]), last: ps(ts.at(-1)!), perFrame: even ? ps(per) : null }
    if (ts.length > 1 && !even) notes.push('The time between frames is not the same everywhere.')
  }
  return {
    atoms: s.n, frames: s.length, elements,
    indexing: `0-based: atoms 0 to ${s.n - 1}, frames 0 to ${s.length - 1}`,
    units: { length: 'angstrom', angle: 'degree' },
    looked: looked.length === s.length ? 'at every frame' : `at ${looked.length} of ${s.length} frames for the cell and the time`,
    periodic, cell, time,
    molecules: { basis: 'bonds guessed from distances in frame 0', count: top.count, kinds: [...kinds.values()] },
    has: { atomNames: !!s.names?.length, residueNames: !!s.resnames?.length },
    notes,
  }
}
const periodicity = (withCell: number, all: number): 'all frames' | 'some frames' | 'no' => (withCell === all ? 'all frames' : withCell ? 'some frames' : 'no')

export type AtomFilter = { molecule?: number; element?: string; name?: string; resname?: string }
export type AtomRow = { index: number; element: string; name: string; resname: string; molecule: number; bonded: number[] }

/** One row per atom that passes every given filter. */
export function atomTable(t: Atoms, filter: AtomFilter, top: Bonding): AtomRow[] {
  const { molecule: mol, element, name, resname } = filter
  const known = (what: string, v: string | undefined, all: string[] | undefined) => {
    if (v === undefined) return
    if (!all?.length) throw new Error(`This file has no ${what}s. Choose by --element or --molecule instead.`)
    const u = [...new Set(all)]
    if (!u.includes(v)) throw new Error(`No atom has the ${what} "${v}". This file has ${u.slice(0, 30).join(', ')}${u.length > 30 ? `, and ${u.length - 30} more` : ''}.`)
  }
  known('element', element, t.symbols); known('atom name', name, t.names); known('residue name', resname, t.resnames)
  if (mol !== undefined && !(mol >= 0 && mol < top.count)) throw new Error(`Molecule ${mol} does not exist. Molecules are numbered 0 to ${top.count - 1}.`)
  const bonded: number[][] = Array.from({ length: t.n }, () => [])
  for (let k = 0; k < top.bonds.length; k += 2) { bonded[top.bonds[k]].push(top.bonds[k + 1]); bonded[top.bonds[k + 1]].push(top.bonds[k]) }
  const out: AtomRow[] = []
  for (let i = 0; i < t.n; i++) {
    if ((mol !== undefined && top.molecule[i] !== mol) || (element !== undefined && t.symbols[i] !== element) || (name !== undefined && t.names![i] !== name) || (resname !== undefined && t.resnames![i] !== resname)) continue
    out.push({ index: i, element: t.symbols[i], name: t.names?.[i] ?? '', resname: t.resnames?.[i] ?? '', molecule: top.molecule[i], bonded: bonded[i].sort((a, b) => a - b) })
  }
  return out
}

/** Reads "4,6,8,14". Refuses anything that could silently measure another atom. */
export function parseAtoms(text: string, n: number): number[] {
  if (!/^\d+(,\d+)*$/.test(text)) throw new Error(`"${text}" is not a list of atoms. Write 0-based indices with commas and no spaces, such as 4,6,8,14.`)
  const atoms = text.split(',').map(Number)
  if (atoms.length < 2 || atoms.length > 4) throw new Error(`"${text}" has ${atoms.length} atom${atoms.length > 1 ? 's' : ''}. Give 2 for a distance, 3 for an angle or 4 for a dihedral.`)
  for (const i of atoms) if (i >= n) throw new Error(`Atom ${i} in "${text}" does not exist. Indices are 0-based, from 0 to ${n - 1}.${i === n ? ' If they come from a 1-based program, subtract 1 from each.' : ''}`)
  if (new Set(atoms).size !== atoms.length) throw new Error(`"${text}" uses the same atom twice.`)
  return atoms
}

/** Every measurement at the chosen frames as CSV, and a report to check that the intended atoms were measured. Holds one frame at a time. */
export async function measureAll(s: FrameSource, lists: number[][], range: FrameRange = {}, top?: Bonding) {
  const ms: (Measurement & { column: string; kind: Kind })[] = lists.map(atoms => {
    const kind = kindOf({ label: '', atoms })
    return { label: atoms.join('-'), atoms, kind, column: `${kind}_${atoms.join('-')}_${ASCII_UNIT[kind]}` }
  })
  for (const m of ms) checkAtoms(m, s.n)
  top ??= bonding(s, await s.read(0))
  const ids = frameIndices(s.length, range), vs = ms.map(() => new Float64Array(ids.length)), times = new Float64Array(ids.length)
  let cell: Cell | null | undefined, mi: MinImage = () => {}, cells = 0
  for (let k = 0; k < ids.length; k++) {
    const f = await s.read(ids[k])
    if (f.cell !== cell) mi = minImage((cell = f.cell))
    if (f.cell) cells++
    times[k] = f.time ?? NaN
    ms.forEach((m, i) => { vs[i][k] = value(chain(f.pos, m.atoms, mi)) })
  }
  const timed = times.every(Number.isFinite)
  const rows = [['frame', ...(timed ? ['time_ps'] : []), ...ms.map(m => m.column)].join(',')]
  ids.forEach((f, k) => rows.push([f, ...(timed ? [ps(times[k])] : []), ...vs.map(v => v[k].toFixed(4))].join(',')))
  const pairs = new Set<string>()
  const wanted = new Set(lists.flat())
  for (let k = 0; k < top.bonds.length; k += 2) if (wanted.has(top.bonds[k]) && wanted.has(top.bonds[k + 1])) pairs.add(`${top.bonds[k]},${top.bonds[k + 1]}`)
  const periodic = periodicity(cells, ids.length), notes = [...s.warnings]
  if (periodic === 'some frames') notes.push(`${ids.length - cells} of ${ids.length} frames have no unit cell and are not wrapped.`)
  if (timed) {
    const back = times.findIndex((t, k) => k > 0 && t <= times[k - 1])
    if (back > 0) notes.push(`Time does not increase from frame ${ids[back - 1]} (${ps(times[back - 1])} ps) to frame ${ids[back]} (${ps(times[back])} ps). Joined trajectories often repeat frames there, which would count twice.`)
  }
  const measurements = ms.map((m, k) => {
    const q = summary(vs[k], m.kind)
    const finite = Array.from(vs[k]).filter(Number.isFinite)
    const bonded = m.atoms.slice(1).map((b, i) => pairs.has(`${Math.min(b, m.atoms[i])},${Math.max(b, m.atoms[i])}`))
    if (m.kind !== 'distance' && !bonded.every(Boolean)) notes.push(`${m.label}: ${m.atoms.slice(1).map((b, i) => `${m.atoms[i]}-${b}`).filter((_, i) => !bonded[i]).join(' and ')} not bonded in frame 0. Check the indices if you meant a chain of bonded atoms.`)
    if (finite.length < vs[k].length) notes.push(`${m.label}: undefined in ${vs[k].length - finite.length} of ${vs[k].length} frames, written as NaN and left out of the statistics.`)
    return {
      column: m.column, kind: m.kind, unit: ASCII_UNIT[m.kind],
      atoms: m.atoms.map(i => ({ index: i, element: s.symbols[i], ...(s.names?.[i] ? { name: s.names[i] } : {}), ...(s.resnames?.[i] ? { resname: s.resnames[i] } : {}), molecule: top.molecule[i] })),
      bonded,
      // The smallest and largest of a circular quantity mean nothing: −179° and 179° are 2° apart.
      ...(finite.length ? { mean: round(q.mean), sd: round(q.sd), ...(m.kind === 'dihedral' ? {} : { min: round(finite.reduce((a, b) => Math.min(a, b))), max: round(finite.reduce((a, b) => Math.max(a, b))) }) } : { mean: null, sd: null }),
    }
  })
  return {
    csv: rows.join('\n') + '\n',
    report: {
      frames: ids.length, firstFrame: ids[0], lastFrame: ids.at(-1), framesInFile: s.length, indexing: '0-based', periodic,
      wrapping: periodic === 'no' ? 'none, the file has no unit cell' : 'each step along the atoms uses the nearest periodic image',
      statistics: 'sd is the spread over frames, not an error bar; dihedrals use circular statistics',
      measurements, notes,
    },
  }
}
