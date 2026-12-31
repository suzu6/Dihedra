import type { Cell, Trajectory } from './types.ts'
import { makeCell } from './cell.ts'
import { toSymbol } from './elements.ts'

const NL = 10
const utf8 = new TextDecoder()

type Columns = { species: number; pos: number; name: number; resname: number }

/** Column positions from an extended XYZ `Properties=` entry. Plain XYZ is species x y z. */
function columns(comment: string): Columns {
  const c: Columns = { species: 0, pos: 1, name: -1, resname: -1 }
  const p = /Properties\s*=\s*"?([^\s"]+)/i.exec(comment)?.[1]?.split(':')
  if (!p) return c
  c.pos = -1
  for (let i = 0, at = 0; i + 2 < p.length; i += 3) {
    const key = p[i].toLowerCase()
    if (key === 'species' || key === 'element') c.species = at
    else if (key === 'pos' && p[i + 2] === '3') c.pos = at
    else if (key === 'name' || key === 'atom_name') c.name = at
    else if (key === 'resname' || key === 'residuenames') c.resname = at
    at += +p[i + 2]
  }
  if (c.pos < 0) throw new Error('The Properties entry has no pos:R:3 column.')
  return c
}

function cellOf(comment: string): Cell | null {
  const l = /Lattice\s*=\s*"([^"]+)"/i.exec(comment)?.[1]
  if (!l) return null
  const flags = /pbc\s*=\s*"([^"]+)"/i.exec(comment)?.[1].trim().split(/\s+/).map(f => /^(t|true|1)$/i.test(f))
  return makeCell(l.trim().split(/\s+/).map(Number), flags?.length === 3 ? (flags as [boolean, boolean, boolean]) : [true, true, true])
}

/** Numbers such as energy=-12.3 in a comment line. CP2K writes "E = -12.3," with spaces and commas. */
function valuesOf(comment: string): Record<string, number> | undefined {
  const out: Record<string, number> = {}
  // What stands in quotes is a list or a text, and may itself look like an entry.
  for (const [, k, v] of comment.replace(/"[^"]*"|\{[^}]*\}/g, '""').matchAll(/(?<![^\s,;])([A-Za-z_][\w.\/-]{0,59})\s*=\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(?=[\s,;]|$)/g)) if (k !== '__proto__') out[k] = +v
  return Object.keys(out).length ? out : undefined
}

/**
 * Incremental (ext)XYZ reader. It works on bytes, because turning a large file into strings first costs most of the time.
 * push() consumes complete frames and returns how many bytes it used; pass the rest again with the next chunk.
 */
export class XyzReader {
  t: Trajectory = { n: 0, symbols: [], frames: [], cells: [], warnings: [] }
  private col: Columns = { species: 0, pos: 1, name: -1, resname: -1 }
  private lastComment = ''
  private lastCell: Cell | null = null
  private tags = new Uint8Array()
  /** Frames that were read before and are no longer in t.frames. Only for messages. */
  private before = 0

  /** Reads one whole frame for a caller that knows where it lies. The first call decides what the atoms are. */
  one(b: Uint8Array, index: number): { pos: Float32Array; cell: Cell | null; values?: Record<string, number> } {
    this.before = index
    this.t.frames = []; this.t.cells = []; delete this.t.values
    if (this.frame(b, 0, true) < 0) throw new Error(`Frame ${index + 1} is cut short.`)
    const [values] = (this.t as Trajectory).values ?? []
    return { pos: this.t.frames.pop()!, cell: this.t.cells.pop()!, ...(values ? { values } : {}) }
  }

  push(b: Uint8Array, last = false): number {
    let at = 0
    for (;;) {
      const next = this.frame(b, at, last)
      if (next < 0) return at
      at = next
    }
  }

  /** Reads the frame that starts at `s`. Returns its end, or −1 when the bytes stop before the frame does. */
  private frame(b: Uint8Array, s: number, last: boolean): number {
    while (s < b.length && (b[s] <= 32)) s++
    if (s >= b.length) return -1
    let e = b.indexOf(NL, s)
    if (e < 0) return -1
    const f = this.before + this.t.frames.length + 1
    const head = utf8.decode(b.subarray(s, e)).trim()
    if (!/^\d+$/.test(head) || +head < 1) throw new Error(`Frame ${f} should start with an atom count, but starts with "${head.slice(0, 40)}".`)
    const n = +head
    if (this.t.n && n !== this.t.n) throw new Error(`Frame ${f} has ${n} atoms, but the first frame has ${this.t.n}. A changing atom count is not supported.`)
    s = e + 1
    e = b.indexOf(NL, s)
    if (e < 0) return -1
    // A frame of n atoms needs at least 8 bytes per line; this skips a hopeless attempt on a short chunk.
    if (!last && b.length - e < n * 8) return -1
    const comment = utf8.decode(b.subarray(s, e))
    const first = !this.t.n
    if (first) this.col = columns(comment)
    const { species, pos, name, resname } = this.col
    const out = new Float32Array(n * 3)
    const tags = first ? new Uint8Array(n * 2) : this.tags
    const symbols: string[] = [], names: string[] = [], resnames: string[] = []
    let p = e + 1
    for (let i = 0; i < n; i++) {
      if (p >= b.length) { if (last) throw new Error(`Frame ${f} ends after ${i} of ${n} atoms.`); return -1 }
      for (let c = 0, got = 0; ; c++) {
        while (b[p] === 32 || b[p] === 9 || b[p] === 13) p++
        if (p >= b.length || b[p] === NL) {
          if (p >= b.length && !last) return -1
          if (got < 3) throw new Error(`Frame ${f}, atom ${i + 1}: expected x y z.`)
          p++
          break
        }
        const from = p
        if (c >= pos && c < pos + 3) {
          // Inline decimal parser. Digits accumulate exactly in a double, far beyond the float32 that stores them.
          let sign = 1, v = 0, exp = 0
          if (b[p] === 45) { sign = -1; p++ } else if (b[p] === 43) p++
          const d0 = p
          while (b[p] >= 48 && b[p] <= 57) v = v * 10 + b[p++] - 48
          let digits = p - d0
          if (b[p] === 46) { const q = ++p; while (b[p] >= 48 && b[p] <= 57) v = v * 10 + b[p++] - 48; exp = q - p; digits += p - q }
          if (digits && (b[p] | 32) === 101) {
            let es = 1, ev = 0
            p++
            if (b[p] === 45) { es = -1; p++ } else if (b[p] === 43) p++
            while (b[p] >= 48 && b[p] <= 57) ev = ev * 10 + b[p++] - 48
            exp += es * ev
          }
          if (!digits || b[p] > 32) {
            while (b[p] > 32) p++
            if (p >= b.length && !last) return -1
            throw new Error(`Frame ${f}, atom ${i + 1}: "${utf8.decode(b.subarray(from, p)).slice(0, 30)}" is not a number.`)
          }
          out[3 * i + c - pos] = sign * (exp ? (exp < 0 ? v / 10 ** -exp : v * 10 ** exp) : v)
          got++
          continue
        }
        while (b[p] > 32) p++
        if (c === species) {
          const [t0, t1] = [b[from], p > from + 1 ? b[from + 1] : 0]
          if (first) { tags[2 * i] = t0; tags[2 * i + 1] = t1; symbols.push(toSymbol(utf8.decode(b.subarray(from, p)))) }
          else if (tags[2 * i] !== t0 || tags[2 * i + 1] !== t1) {
            if (p >= b.length && !last) return -1
            throw new Error(`Frame ${f}, atom ${i + 1} changed element. The atom order must stay the same in every frame, or tracked atoms would be mixed up.`)
          }
        } else if (first && c === name) names.push(utf8.decode(b.subarray(from, p)))
        else if (first && c === resname) resnames.push(utf8.decode(b.subarray(from, p)))
      }
    }
    if (first) {
      Object.assign(this.t, { n, symbols, names: names.length ? names : undefined, resnames: resnames.length ? resnames : undefined })
      this.tags = tags
    }
    if (comment !== this.lastComment) { this.lastComment = comment; this.lastCell = cellOf(comment) }
    const values = valuesOf(comment)
    if (values) (this.t.values ??= [])[this.t.frames.length] = values
    this.t.frames.push(out)
    this.t.cells.push(this.lastCell)
    return p
  }
}

export function parseXyz(text: string | Uint8Array): Trajectory {
  const b = typeof text === 'string' ? new TextEncoder().encode(text) : text
  const r = new XyzReader()
  r.push(b, true)
  if (!r.t.n) throw new Error('No frames found.')
  return r.t
}

/** Reads a (large) XYZ stream without holding the file text in memory. */
export async function readXyz(stream: AsyncIterable<Uint8Array>, onProgress?: (bytes: number, frames: number) => void): Promise<Trajectory> {
  const r = new XyzReader()
  let parts: Uint8Array[] = [], size = 0, need = 8 << 20, seen = 0
  const flush = (last: boolean) => {
    const b = new Uint8Array(size)
    let o = 0
    for (const p of parts) { b.set(p, o); o += p.length }
    const before = r.t.frames.length
    const used = r.push(b, last)
    const rest = b.slice(used)
    parts = [rest]; size = rest.length
    // Frames larger than the buffer: wait for twice as much before the next try, so the retries stay linear.
    need = r.t.frames.length === before ? size * 2 : Math.max(8 << 20, size * 2)
  }
  for await (const c of stream) {
    parts.push(c); size += c.length; seen += c.length
    if (size >= need) { flush(false); onProgress?.(seen, r.t.frames.length) }
  }
  flush(true)
  onProgress?.(seen, r.t.frames.length)
  if (!r.t.n) throw new Error('No frames found.')
  return r.t
}

/** Reads PDB, one frame per MODEL. */
export function parsePdb(text: string): Trajectory {
  const t: Trajectory = { n: 0, symbols: [], names: [], resnames: [], frames: [], cells: [], warnings: [] }
  let cell: Cell | null = null
  let xyz: number[] = []
  let alt = 0
  const end = () => {
    if (!xyz.length) return
    if (t.n && xyz.length !== 3 * t.n) throw new Error(`Model ${t.frames.length + 1} has ${xyz.length / 3} atoms, but the first has ${t.n}.`)
    t.n = xyz.length / 3
    t.frames.push(Float32Array.from(xyz)); t.cells.push(cell); xyz = []
  }
  for (const l of text.split(/\r?\n/)) {
    const rec = l.slice(0, 6)
    if (rec === 'CRYST1') {
      const [a, b, c, al, be, ga] = [6, 15, 24, 33, 40, 47].map((s, i) => +l.slice(s, s + (i < 3 ? 9 : 7)))
      const [ca, cb, cg] = [al, be, ga].map(x => Math.cos((x * Math.PI) / 180))
      const sg = Math.sin((ga * Math.PI) / 180)
      const cy = (ca - cb * cg) / sg
      // 1 × 1 × 1 is the PDB convention for "no crystal".
      cell = a * b * c > 1.001 ? makeCell([a, 0, 0, b * cg, b * sg, 0, c * cb, c * cy, c * Math.sqrt(Math.max(0, 1 - cb * cb - cy * cy))].map(v => (Math.abs(v) < 1e-9 ? 0 : v))) : null
    } else if (rec === 'ATOM  ' || rec === 'HETATM') {
      if (l[16] !== ' ' && l[16] !== 'A' && l[16] !== '1') { alt++; continue }
      const p = [l.slice(30, 38), l.slice(38, 46), l.slice(46, 54)].map(s => (s.trim() ? +s : NaN))
      if (!p.every(Number.isFinite)) throw new Error(`Bad coordinates: "${l.slice(0, 54)}"`)
      xyz.push(...p)
      if (!t.frames.length) {
        const name = l.slice(12, 16).trim(), el = l.slice(76, 78).trim()
        // Without an element column, columns 13–14 hold the element, right-aligned: " CA " is carbon and "CA  " is calcium.
        t.symbols.push(toSymbol(el || (l[12] === ' ' || /\d/.test(l[12]) ? l[13] : rec === 'ATOM  ' ? name[0] : l.slice(12, 14))))
        t.names!.push(name); t.resnames!.push(l.slice(17, 20).trim())
      }
    } else if (rec === 'ENDMDL' || rec.startsWith('END')) end()
  }
  end()
  if (!t.n) throw new Error('No ATOM records found.')
  if (alt) t.warnings.push(`${alt} alternate-location atoms were skipped.`)
  return t
}

/**
 * Compact binary: "DTRJ", uint32 header length, JSON header padded to 4 bytes, then int16 coordinates.
 * About 5× smaller than XYZ. The rounding step is in the header (0.001–0.002 Å for the bundled examples).
 */
export function packTrajectory(t: Trajectory): Uint8Array<ArrayBuffer> {
  let max = 0
  for (const f of t.frames) for (const v of f) max = Math.max(max, Math.abs(v))
  const step = Math.max(0.001, max / 32767)
  const constant = t.cells.every(c => c === t.cells[0] || String(c?.m) === String(t.cells[0]?.m))
  const cells = (constant ? t.cells.slice(0, 1) : t.cells).map(c => c && { m: Array.from(c.m), pbc: c.pbc })
  const keys = [...new Set((t.values ?? []).flatMap(v => Object.keys(v ?? {})))], values = keys.length ? Object.fromEntries(keys.map(k => [k, t.frames.map((_, f) => t.values![f]?.[k] ?? null)])) : undefined
  let json = JSON.stringify({ n: t.n, frames: t.frames.length, step, symbols: t.symbols, names: t.names, resnames: t.resnames, cells, values })
  while (new TextEncoder().encode(json).length % 4) json += ' '
  const h = new TextEncoder().encode(json)
  const out = new Uint8Array(8 + h.length + t.frames.length * t.n * 6)
  out.set([68, 84, 82, 74])
  new DataView(out.buffer).setUint32(4, h.length, true)
  out.set(h, 8)
  const q = new DataView(out.buffer, 8 + h.length)
  t.frames.forEach((f, k) => f.forEach((v, i) => q.setInt16((k * t.n * 3 + i) * 2, Math.round(v / step), true)))
  return out
}
export function unpackTrajectory(b: Uint8Array): Trajectory {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const hl = v.getUint32(4, true)
  const h = JSON.parse(utf8.decode(b.subarray(8, 8 + hl)))
  const cells = h.cells.map((c: { m: number[]; pbc: [boolean, boolean, boolean] } | null) => c && makeCell(c.m, c.pbc))
  if (b.length < 8 + hl + h.frames * h.n * 6) throw new Error('The file is cut short.')
  const given = Object.entries((h.values ?? {}) as Record<string, (number | null)[]>)
  return {
    n: h.n, symbols: h.symbols, names: h.names, resnames: h.resnames, warnings: [],
    ...(given.length ? { values: Array.from({ length: h.frames }, (_, f) => Object.fromEntries(given.flatMap(([k, v]) => (typeof v[f] === 'number' ? [[k, v[f]]] : [])))) } : {}),
    cells: Array.from({ length: h.frames }, (_, i) => cells[Math.min(i, cells.length - 1)]),
    frames: Array.from({ length: h.frames }, (_, k) => {
      const f = new Float32Array(h.n * 3)
      for (let i = 0; i < f.length; i++) f[i] = v.getInt16(8 + hl + (k * h.n * 3 + i) * 2, true) * h.step
      return f
    }),
  }
}
export const isPacked = (b: Uint8Array): boolean => b[0] === 68 && b[1] === 84 && b[2] === 82 && b[3] === 74

/** Reads a whole file by its content and name: packed, PDB, or (ext)XYZ. */
export function parseAny(b: Uint8Array, name = ''): Trajectory {
  if (isPacked(b)) return unpackTrajectory(b)
  return /\.(pdb|ent)$/i.test(name) || /^(HEADER|CRYST1|REMARK|MODEL|ATOM|TITLE|COMPND)/.test(utf8.decode(b.subarray(0, 8))) ? parsePdb(utf8.decode(b)) : parseXyz(b)
}
