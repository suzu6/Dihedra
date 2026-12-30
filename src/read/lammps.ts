import type { Cell } from '../core/types.ts'
import type { Frame, FrameSource } from '../core/source.ts'
import type { ByteSource, Progress } from './bytes.ts'
import type { Topology } from './topology.ts'
import { makeCell } from '../core/cell.ts'
import { SYMBOLS } from '../core/elements.ts'
import { build, indexText, matched } from './open.ts'
import { Tokens } from './text.ts'

/**
 * LAMMPS text dump (dump atom or dump custom). LAMMPS writes the atoms of a frame in any order, so they are put in the order of their ids.
 * Lengths are taken as Å, which holds for the units real and metal.
 */
export async function openLammps(bytes: ByteSource, topology?: Topology, onProgress?: Progress): Promise<FrameSource> {
  let n = 0
  const x = await indexText(bytes, async (l, f) => {
    for (;;) {
      const s = await l.line()
      if (s === null) return null
      if (s.startsWith('ITEM: NUMBER OF ATOMS')) {
        const m = +((await l.line()) ?? NaN)
        if (!Number.isInteger(m) || m < 1) throw new Error(`Frame ${f} of the dump has no valid number of atoms.`)
        if (n && m !== n) throw new Error(`Frame ${f} has ${m} atoms, but the first frame has ${n}. A changing atom count is not supported.`)
        n = m
      } else if (s.startsWith('ITEM: ATOMS')) return n
    }
  }, onProgress)
  const first = frame(await bytes.read(x.start[0], x.end[0]), n, 0, null, true)
  const warnings: string[] = []
  let symbols: string[], names = first.types
  if (topology) { matched(topology, n); ({ symbols, names } = topology); warnings.push(...topology.warnings) }
  else if (first.elements) {
    symbols = first.elements
    // Without `dump_modify element`, LAMMPS calls every type C.
    if (new Set(symbols).size === 1 && symbols[0] === 'C' && new Set(first.types).size > 1) warnings.push('Every atom type is called C. LAMMPS does this when dump_modify element is not set, so the elements are probably wrong.')
  }
  else {
    symbols = Array<string>(n).fill('X')
    warnings.push('The dump gives atom types but no elements. Open it together with the LAMMPS data file, or write the dump with an element column.')
  }
  if (first.ids && first.ids.some((id, i) => i > 0 && id === first.ids![i - 1])) throw new Error('Two atoms of the dump have the same id.')
  return build(bytes, { n, symbols, names, resnames: topology?.resnames, warnings }, x.start.length, x.warnings,
    async index => { const { pos, cell } = frame(await bytes.read(x.start[index], x.end[index]), n, index, first.ids, false); return { index, pos, cell } satisfies Frame })
}

type Parsed = { pos: Float32Array; cell: Cell | null; ids: Float64Array | null; elements?: string[]; types?: string[] }
function frame(b: Uint8Array, n: number, index: number, known: Float64Array | null, first: boolean): Parsed {
  const t = new Tokens(b), bad = (why: string) => new Error(`Frame ${index} of the dump: ${why}`)
  let cols: string[] = [], low = [0, 0, 0], m = [0, 0, 0, 0, 0, 0, 0, 0, 0], pbc: [boolean, boolean, boolean] = [true, true, true]
  const words = (): string[] => { const out: string[] = []; for (let w = t.word(); w; w = t.word()) out.push(w); t.nextLine(); return out }
  while (!cols.length) {
    const w = words()
    if (w[1] === 'ATOMS') cols = w.slice(2)
    else if (w[1] === 'BOX') {
      const flags = w.filter(s => /^[pfsm]{2}$/.test(s))
      if (flags.length === 3) pbc = flags.map(s => s === 'pp') as typeof pbc
      const r = [0, 1, 2].map(() => words().map(Number))
      if (r.flat().some(v => !Number.isFinite(v)) || r.some(q => q.length < 2)) throw bad('the box cannot be read.')
      if (w.includes('abc')) { low = r.map(q => q[3]); m = r.flatMap(q => q.slice(0, 3)) }
      else {
        const [xy, xz, yz] = r.map(q => q[2] ?? 0)
        // The bounds enclose the tilted box, so they are wider than the box itself.
        low = [r[0][0] - Math.min(0, xy, xz, xy + xz), r[1][0] - Math.min(0, yz), r[2][0]]
        const high = [r[0][1] - Math.max(0, xy, xz, xy + xz), r[1][1] - Math.max(0, yz), r[2][1]]
        m = [high[0] - low[0], 0, 0, xy, high[1] - low[1], 0, xz, yz, high[2] - low[2]]
      }
    } else if (t.p >= b.length) throw bad('there is no list of atoms.')
  }
  // Wrapped coordinates come first when a dump has both: unwrapped atoms drift out of the box, which makes a picture useless.
  const kinds = [['x', 'y', 'z'], ['xs', 'ys', 'zs'], ['xu', 'yu', 'zu'], ['xsu', 'ysu', 'zsu']]
  const kind = kinds.find(k => k.every(c => cols.includes(c)))
  if (!kind) throw bad('the atoms have no x y z, xs ys zs, xu yu zu or xsu ysu zsu columns.')
  const scaled = kind[0].includes('s')
  // What to do with each column: 0…2 a coordinate, 3 id, 4 element, 5 type, −1 nothing.
  const use = cols.map(c => (kind.includes(c) ? kind.indexOf(c) : c === 'id' ? 3 : first && c === 'element' ? 4 : first && c === 'type' ? 5 : -1))
  const last = use.reduce((a, u, c) => (u >= 0 ? c : a), 0)
  const raw = new Float32Array(3 * n), ids = use.includes(3) ? new Float64Array(n) : null, el: string[] = [], ty: string[] = []
  for (let i = 0; i < n; i++) {
    for (let c = 0; c <= last; c++) {
      const u = use[c]
      if (u === -1) t.skip()
      else if (u < 3) { const v = t.number(); if (v !== v) throw bad(`atom line ${i + 1} has a coordinate that is not a number.`); raw[3 * i + u] = v }
      else if (u === 3) ids![i] = t.number()
      else (u === 4 ? el : ty).push(t.word())
    }
    t.nextLine()
  }
  if (scaled) for (let i = 0; i < n; i++) {
    const [a, c, d] = [raw[3 * i], raw[3 * i + 1], raw[3 * i + 2]]
    for (let k = 0; k < 3; k++) raw[3 * i + k] = low[k] + a * m[k] + c * m[3 + k] + d * m[6 + k]
  }
  const cell = makeCell(m, pbc)
  if (!ids) return { pos: raw, cell, ids, ...labels(el, ty) }
  // Dumps that are already sorted need no second copy.
  let sorted = true
  for (let i = 0; i < n && sorted; i++) sorted = known ? ids[i] === known[i] : !i || ids[i] > ids[i - 1]
  if (sorted) return { pos: raw, cell, ids, ...labels(el, ty) }
  const order = known ? null : Uint32Array.from({ length: n }, (_, i) => i).sort((a, c) => ids[a] - ids[c])
  const all = known ?? Float64Array.from(order!, i => ids[i]), pos = new Float32Array(3 * n), dense = all[n - 1] - all[0] === n - 1
  const seen = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const r = dense ? ids[i] - all[0] : search(all, ids[i])
    if (all[r] !== ids[i] || seen[r]) throw bad(`atom ${ids[i]} ${seen[r] ? 'appears twice' : 'is not in the first frame'}.`)
    seen[r] = 1
    pos[3 * r] = raw[3 * i]; pos[3 * r + 1] = raw[3 * i + 1]; pos[3 * r + 2] = raw[3 * i + 2]
  }
  return { pos, cell, ids: all, ...(order ? labels(el.length ? Array.from(order, i => el[i]) : el, ty.length ? Array.from(order, i => ty[i]) : ty) : {}) }
}
function labels(el: string[], ty: string[]): { elements?: string[]; types?: string[] } {
  // Only true symbols count: LAMMPS writes "C" for every type when no elements were given, but anything else is a name.
  return { ...(el.length ? { elements: el.map(e => (SYMBOLS.includes(e) ? e : 'X')) } : {}), ...(ty.length ? { types: ty } : {}) }
}
function search(a: Float64Array, v: number): number {
  let lo = 0, hi = a.length - 1
  while (lo < hi) { const c = (lo + hi) >> 1; if (a[c] < v) lo = c + 1; else hi = c }
  return lo
}
