import { SYMBOLS, toSymbol } from '../core/elements.ts'
import { MASSES } from './masses.ts'

/** What the atoms are. XTC and DCD hold only coordinates, so this comes from another file. */
export type Topology = { n: number; symbols: string[]; names?: string[]; resnames?: string[]; warnings: string[] }

/** The element with the nearest mass. X when none is within 0.6 u, as for coarse-grained beads. */
export function fromMass(m: number): string {
  let best = 0
  for (let z = 1; z < MASSES.length; z++) if (Math.abs(MASSES[z] - m) < Math.abs(MASSES[best] - m)) best = z
  // Hydrogen is often made heavier to allow longer time steps.
  if (m > 1.5 && m < 3.9) return 'H'
  return best && Math.abs(MASSES[best] - m) <= 0.6 ? SYMBOLS[best] : 'X'
}

// Two-letter names that are this element whatever the residue is. CA, CD, CE, NA, HG and the like are not here: in proteins they are C, N and H.
const CLEAR = new Set('AU PT AG CU FE NI ZN TI AL SI CL BR PD RU RH ZR MG LI IR MO MN CR SE GA GE'.split(' '))
/** Element from an atom name such as OW, HW1, PT or CA. An ion or a metal has its element as the residue name too. */
export function fromName(name: string, resname = ''): string {
  const a = name.replace(/^[^A-Za-z]+/, '').replace(/[^A-Za-z].*$/, '').toUpperCase()
  const two = a.slice(0, 2), r = resname.toUpperCase()
  if (a.length === 2 && (CLEAR.has(a) || r.replace(/[^A-Z].*$/, '') === a)) return toSymbol(a)
  if (two.length === 2 && CLEAR.has(two) && r.startsWith(two)) return toSymbol(two)
  return toSymbol(a.slice(0, 1))
}
const GUESSED = 'Elements were guessed from the atom names.'

export type Gro = Topology & { pos: Float32Array; box: number[]; end: number }
/** One GRO frame starting at a character position. Coordinates in Å. */
export function parseGro(text: string, from = 0): Gro {
  const line = () => { let e = text.indexOf('\n', from); if (e < 0) e = text.length; const l = text.slice(from, e); from = e + 1; return l }
  line()
  const n = +line()
  if (!Number.isInteger(n) || n < 1) throw new Error('The second line of a GRO file must be the number of atoms.')
  const t: Gro = { n, symbols: [], names: [], resnames: [], warnings: [GUESSED], pos: new Float32Array(3 * n), box: [], end: 0 }
  let w = 0
  for (let i = 0; i < n; i++) {
    const l = line()
    // The distance between the decimal points gives the column width, because the precision may vary.
    if (!i) { const d = l.indexOf('.', 20); w = l.indexOf('.', d + 1) - d }
    const name = l.slice(10, 15).trim(), res = l.slice(5, 10).trim()
    t.names!.push(name); t.resnames!.push(res); t.symbols.push(fromName(name, res))
    for (let k = 0; k < 3; k++) {
      const s = l.slice(20 + k * w, 20 + (k + 1) * w), v = +s
      if (!s.trim() || !Number.isFinite(v)) throw new Error(`Atom ${i + 1} of the GRO file has bad coordinates: "${l.slice(0, 60)}"`)
      t.pos[3 * i + k] = v * 10
    }
  }
  // xx yy zz xy xz yx yz zx zy
  const b = line().trim().split(/\s+/).map(v => +v * 10)
  t.box = b.length === 9 ? [b[0], b[3], b[4], b[5], b[1], b[6], b[7], b[8], b[2]] : b.length === 3 ? [b[0], 0, 0, 0, b[1], 0, 0, 0, b[2]] : []
  t.end = from
  return t
}

/** CHARMM, NAMD or X-PLOR PSF. Elements come from the masses. */
export function parsePsf(text: string): Topology {
  const m = /^\s*(\d+)\s+!NATOM.*$/m.exec(text)
  if (!m) throw new Error('The PSF file has no !NATOM section.')
  const n = +m[1], t: Topology = { n, symbols: [], names: [], resnames: [], warnings: [] }
  const lines = text.slice(m.index + m[0].length).split(/\r?\n/, n + 1)
  for (let i = 1; i <= n; i++) {
    const w = (lines[i] ?? '').trim().split(/\s+/)
    // id segment resid resname name type charge mass
    if (w.length < 8 || !(+w[7] >= 0)) throw new Error(`Atom ${i} of the PSF file cannot be read.`)
    t.resnames!.push(w[3]); t.names!.push(w[4]); t.symbols.push(fromMass(+w[7]))
  }
  return t
}

const STYLES: Record<string, number> = { atomic: 1, charge: 1, full: 2, molecular: 2, bond: 2, angle: 2 }
/** LAMMPS data file, for the atom types and their masses. Atoms are ordered by id, as in the sorted dump. */
export function parseLammpsData(text: string): Topology {
  const n = +(/^\s*(\d+)\s+atoms\b/m.exec(text)?.[1] ?? 0)
  const body = (name: string): { hint: string; lines: string[] } | null => {
    const m = new RegExp(`^[ \\t]*${name}[ \\t]*(?:#[ \\t]*(\\S+))?.*\\r?\\n[ \\t]*\\r?\\n`, 'm').exec(text)
    return m && { hint: m[1] ?? '', lines: text.slice(m.index + m[0].length).split(/\r?\n[ \t]*\r?\n/, 1)[0].split(/\r?\n/).filter(l => l.trim()) }
  }
  const masses = body('Masses'), atoms = body('Atoms')
  if (!n || !masses || !atoms) throw new Error('The LAMMPS data file needs an atom count, a Masses section and an Atoms section.')
  const element = new Map<string, string>(), label = new Map<string, string>()
  for (const l of masses.lines) {
    const [id, m] = l.trim().split(/\s+/), note = /#\s*(\S+)/.exec(l)?.[1]
    element.set(id, fromMass(+m)); label.set(id, note ?? id)
  }
  let at = STYLES[atoms.hint]
  if (!at) {
    // No style is written. The columns after the type are a charge or coordinates, and those before it are integers.
    const w = atoms.lines[0].replace(/#.*/, '').trim().split(/\s+/)
    const images = w.length >= 8 && w.slice(-3).every(v => /^-?\d+$/.test(v)) ? 3 : 0
    at = ({ 5: 1, 6: /^\d+$/.test(w[2]) ? 2 : 1, 7: 2 } as Record<number, number>)[w.length - images]
    if (!at) throw new Error('The atom style of the LAMMPS data file is not known. Write it after the heading, such as "Atoms # full".')
  }
  if (atoms.lines.length !== n) throw new Error(`The LAMMPS data file promises ${n} atoms, but lists ${atoms.lines.length}.`)
  const rows = atoms.lines.map(l => l.trim().split(/\s+/)).sort((a, b) => +a[0] - +b[0])
  const symbols = rows.map((r, i) => { const e = element.get(r[at]); if (!e) throw new Error(`Atom ${r[0]} has the type ${r[at]}, which has no mass.`); return e })
  return { n, symbols, names: rows.map(r => label.get(r[at])!), warnings: symbols.includes('X') ? ['Some masses match no element. Those atoms are shown as X.'] : [] }
}
