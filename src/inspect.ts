import type { Kind, Measurement, Trajectory } from './core/types.ts'
import { findBonds } from './core/bonds.ts'
import { cellVolume } from './core/cell.ts'
import { kindOf, series } from './core/measure.ts'
import { formula, molecules } from './core/molecules.ts'
import { summary } from './core/stats.ts'

const ASCII_UNIT: Record<Kind, string> = { distance: 'angstrom', angle: 'deg', dihedral: 'deg' }
const round = (v: number, d = 4) => +v.toFixed(d)

/** Bonds and molecules as they are in the first frame. */
export type Topology = { bonds: Uint32Array; molecule: Int32Array; count: number }
export function topology(t: Trajectory): Topology {
  const bonds = findBonds(t.frames[0], t.symbols, t.cells[0])
  const { of, count } = molecules(t.n, bonds)
  return { bonds, molecule: of, count }
}

function periodicity(t: Trajectory): { periodicFrames: number; periodic: 'all frames' | 'some frames' | 'no' } {
  const k = t.cells.filter(Boolean).length
  return { periodicFrames: k, periodic: k === t.cells.length ? 'all frames' : k ? 'some frames' : 'no' }
}

/** What a trajectory contains, as plain JSON data. */
export function describe(t: Trajectory, top: Topology = topology(t)) {
  const elements: Record<string, number> = {}
  for (const s of t.symbols) elements[s] = (elements[s] ?? 0) + 1
  const members: number[][] = Array.from({ length: top.count }, () => [])
  top.molecule.forEach((m, i) => members[m].push(i))
  const kinds = new Map<string, { formula: string; count: number; atomsEach: number; firstMolecule: number; firstAtoms: number[] }>()
  members.forEach((atoms, m) => {
    const f = formula(atoms.map(i => t.symbols[i]))
    const k = kinds.get(f)
    if (k) k.count++
    else kinds.set(f, { formula: f, count: 1, atomsEach: atoms.length, firstMolecule: m, firstAtoms: atoms.slice(0, 5) })
  })
  const c = t.cells[0]
  const { periodic } = periodicity(t)
  const notes: string[] = [...t.warnings]
  if (periodic === 'no') notes.push('The file has no unit cell, so distances are not wrapped. If the simulation was periodic, a molecule cut by the boundary gives wrong values.')
  if (periodic === 'some frames') notes.push('Only some frames have a unit cell. Frames without one are not wrapped.')
  let cell = null
  if (c) {
    const v = [0, 3, 6].map(k => Array.from(c.m.subarray(k, k + 3)))
    const len = v.map(a => Math.hypot(...a))
    const angle = (i: number, j: number) => round((Math.acos(Math.max(-1, Math.min(1, v[i].reduce((s, x, k) => s + x * v[j][k], 0) / len[i] / len[j]))) * 180) / Math.PI)
    cell = {
      vectors: v, lengths: len.map(l => round(l)), angles: [angle(1, 2), angle(0, 2), angle(0, 1)], volume: round(cellVolume(c.m)), pbc: c.pbc,
      constant: t.cells.every(d => d === c || (d !== null && d.m.every((x, k) => x === c.m[k]) && d.pbc.every((x, k) => x === c.pbc[k]))),
    }
  }
  return {
    atoms: t.n, frames: t.frames.length, elements,
    indexing: `0-based: atoms 0 to ${t.n - 1}, frames 0 to ${t.frames.length - 1}`,
    units: { length: 'angstrom', angle: 'degree' },
    periodic, cell,
    molecules: { basis: 'bonds guessed from distances in frame 0', count: top.count, kinds: [...kinds.values()] },
    has: { atomNames: !!t.names?.length, residueNames: !!t.resnames?.length },
    notes,
  }
}

export type AtomFilter = { molecule?: number; element?: string; name?: string; resname?: string }
export type AtomRow = { index: number; element: string; name: string; resname: string; molecule: number; bonded: number[] }

/** One row per atom that passes every given filter. */
export function atomTable(t: Trajectory, filter: AtomFilter = {}, top: Topology = topology(t)): AtomRow[] {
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

/** Every measurement at every frame as CSV, and a report to check that the intended atoms were measured. */
export function measureAll(t: Trajectory, lists: number[][], top: Topology = topology(t)) {
  const ms: (Measurement & { column: string; kind: Kind })[] = lists.map(atoms => {
    const kind = kindOf({ label: '', atoms })
    return { label: atoms.join('-'), atoms, kind, column: `${kind}_${atoms.join('-')}_${ASCII_UNIT[kind]}` }
  })
  const vs = ms.map(m => series(t, m))
  const rows = [['frame', ...ms.map(m => m.column)].join(',')]
  for (let f = 0; f < t.frames.length; f++) rows.push([f, ...vs.map(v => v[f].toFixed(4))].join(','))
  const pairs = new Set<string>()
  const wanted = new Set(lists.flat())
  for (let k = 0; k < top.bonds.length; k += 2) if (wanted.has(top.bonds[k]) && wanted.has(top.bonds[k + 1])) pairs.add(`${top.bonds[k]},${top.bonds[k + 1]}`)
  const { periodic } = periodicity(t)
  const notes = [...t.warnings]
  const measurements = ms.map((m, k) => {
    const s = summary(vs[k], m.kind)
    const finite = Array.from(vs[k]).filter(Number.isFinite)
    const bonded = m.atoms.slice(1).map((b, i) => pairs.has(`${Math.min(b, m.atoms[i])},${Math.max(b, m.atoms[i])}`))
    if (m.kind !== 'distance' && !bonded.every(Boolean)) notes.push(`${m.label}: ${m.atoms.slice(1).map((b, i) => `${m.atoms[i]}-${b}`).filter((_, i) => !bonded[i]).join(' and ')} not bonded in frame 0. Check the indices if you meant a chain of bonded atoms.`)
    if (finite.length < vs[k].length) notes.push(`${m.label}: undefined in ${vs[k].length - finite.length} of ${vs[k].length} frames, written as NaN and left out of the statistics.`)
    return {
      column: m.column, kind: m.kind, unit: ASCII_UNIT[m.kind],
      atoms: m.atoms.map(i => ({ index: i, element: t.symbols[i], ...(t.names?.[i] ? { name: t.names[i] } : {}), ...(t.resnames?.[i] ? { resname: t.resnames[i] } : {}), molecule: top.molecule[i] })),
      bonded,
      // The smallest and largest of a circular quantity mean nothing: −179° and 179° are 2° apart.
      ...(finite.length ? { mean: round(s.mean), sd: round(s.sd), ...(m.kind === 'dihedral' ? {} : { min: round(finite.reduce((a, b) => Math.min(a, b))), max: round(finite.reduce((a, b) => Math.max(a, b))) }) } : { mean: null, sd: null }),
    }
  })
  return {
    csv: rows.join('\n') + '\n',
    report: {
      frames: t.frames.length, indexing: '0-based', periodic,
      wrapping: periodic === 'no' ? 'none, the file has no unit cell' : 'each step along the atoms uses the nearest periodic image',
      statistics: 'sd is the spread over frames, not an error bar; dihedrals use circular statistics',
      measurements, notes,
    },
  }
}
