import type { Frame, FrameSource } from '../core/source.ts'
import { checkIndex, fromTrajectory } from '../core/source.ts'
import { makeCell } from '../core/cell.ts'
import { isPacked, parsePdb, unpackTrajectory, XyzReader } from '../core/parse.ts'
import { breather, fromBlob, view, type ByteSource, type Progress } from './bytes.ts'
import { decodeXtc, indexXtc } from './xtc.ts'
import { openDcd, readDcd } from './dcd.ts'
import { indexTrr, readTrr } from './trr.ts'
import { openLammps } from './lammps.ts'
import { openVasp } from './vasp.ts'
import { parseGro, parseLammpsData, parsePsf, type Topology } from './topology.ts'
import { decode, Lines } from './text.ts'
import { NeedsTopology } from './needs.ts'

export { NeedsTopology }
export type NamedFile = { name: string; bytes: ByteSource }
export type OpenOptions = { /** Needed for XTC, TRR and DCD, and for a LAMMPS dump without elements. */ topology?: Topology; onProgress?: Progress }
type Format = 'xtc' | 'trr' | 'dcd' | 'dump' | 'vasp' | 'dtrj' | 'pdb' | 'gro' | 'psf' | 'data' | 'xyz'

/** By content where the format has a signature, and by name otherwise. */
export async function formatOf({ name, bytes }: NamedFile): Promise<Format> {
  const b = await bytes.read(0, 4096), v = view(b), text = decode(b)
  if (b.length >= 8) {
    const m = v.getInt32(0)
    if (m === 1995 || m === 2023) return 'xtc'
    if (m === 1993) return 'trr'
    if (text.slice(4, 8) === 'CORD') return 'dcd'
    if (isPacked(b)) return 'dtrj'
    if (/^(CDF|\x89HDF)/.test(text) || (b[0] === 0x89 && text.slice(1, 4) === 'HDF')) throw new Error(`${name}: NetCDF and HDF5 trajectories cannot be read yet. Convert to XTC or DCD first, for example with MDAnalysis or cpptraj.`)
  }
  if (/^\s*ITEM: /.test(text)) return 'dump'
  if (/(XDATCAR|POSCAR|CONTCAR)|\.vasp$/i.test(name) || /^\s*Direct configuration=/m.test(text)) return 'vasp'
  if (/\.gro$/i.test(name)) return 'gro'
  if (/\.psf$/i.test(name) || /^PSF\b/.test(text)) return 'psf'
  if (/\.(pdb|ent)$/i.test(name) || /^(HEADER|CRYST1|REMARK|MODEL|ATOM  |HETATM|TITLE |COMPND)/.test(text)) return 'pdb'
  if (/^\s*\d+[ \t]+atoms\b/m.test(text) && /^\s*\d+[ \t]+atom types\b/m.test(text)) return 'data'
  return 'xyz'
}

const whole = async (b: ByteSource, what: string): Promise<Uint8Array> => {
  if (b.size > 2 ** 29) throw new Error(`This ${what} file is larger than 512 MB, which is too large to read at once. Convert it to XTC, DCD or XYZ.`)
  return b.read(0, b.size)
}
const memory = (bytes: ByteSource, s: FrameSource): FrameSource => ({ ...s, close: async () => bytes.close?.() })

/** Opens a trajectory or a structure. Only the positions of the frames are looked up now; coordinates are read when asked for. */
export async function openSource(file: NamedFile, opts: OpenOptions = {}): Promise<FrameSource> {
  const { bytes } = file, format = await formatOf(file)
  switch (format) {
    case 'xtc': {
      const top = opts.topology
      if (!top) throw new NeedsTopology(file.name)
      const x = await indexXtc(bytes, opts.onProgress)
      return build(bytes, matched(top, x.n), x.start.length - 1, x.warnings, async i => decodeXtc(await bytes.read(x.start[i], x.start[i + 1]), i))
    }
    case 'dcd': {
      if (!opts.topology) throw new NeedsTopology(file.name)
      const d = await openDcd(bytes)
      return build(bytes, matched(opts.topology, d.n), d.frames, d.warnings, i => readDcd(bytes, d, i))
    }
    case 'trr': {
      if (!opts.topology) throw new NeedsTopology(file.name)
      const x = await indexTrr(bytes, opts.onProgress)
      return build(bytes, matched(opts.topology, x.n), x.frames.length, x.warnings, i => readTrr(bytes, x.n, x.frames[i], i))
    }
    case 'dump': return openLammps(bytes, opts.topology, opts.onProgress)
    case 'vasp': return openVasp(bytes, opts.onProgress)
    case 'dtrj': return memory(bytes, fromTrajectory(unpackTrajectory(await whole(bytes, 'DTRJ'))))
    case 'pdb': return memory(bytes, fromTrajectory(parsePdb(decode(await whole(bytes, 'PDB')))))
    case 'psf': case 'data': throw new Error(`${file.name} describes the atoms, but has no trajectory. Open it together with its trajectory, such as an XTC or DCD file.`)
    case 'gro': return openGro(bytes, opts.onProgress)
    case 'xyz': return openXyz(bytes, opts.onProgress)
  }
}

/** Reads what the atoms are from any file that says so. */
export async function readTopology(file: NamedFile): Promise<Topology> {
  const f = await formatOf(file)
  if (f === 'psf') return parsePsf(decode(await whole(file.bytes, 'PSF')))
  if (f === 'data') return parseLammpsData(decode(await whole(file.bytes, 'LAMMPS data')))
  if (f === 'xtc' || f === 'trr' || f === 'dcd') throw new NeedsTopology(file.name)
  // Only the first frame matters, so a long XYZ is not indexed.
  if (f === 'xyz') {
    const l = new Lines(file.bytes), n = +((await l.line()) ?? '')
    if (Number.isInteger(n) && n > 0 && (await l.skip(n + 1))) { const r = new XyzReader(); r.one(await file.bytes.read(0, l.at), 0); return { ...r.t, warnings: [] } }
  }
  const { n, symbols, names, resnames, warnings } = await openSource(file)
  return { n, symbols, names, resnames, warnings }
}
export function matched(t: Topology, n: number): Topology {
  if (t.n !== n) throw new Error(`The trajectory has ${n} atoms, but the file that names them has ${t.n}. They must describe the same system, in the same order.`)
  return t
}

export function build(bytes: ByteSource, t: Topology, length: number, warnings: string[], read: (i: number) => Promise<Frame>): FrameSource {
  return {
    n: t.n, symbols: t.symbols, names: t.names, resnames: t.resnames, length, warnings: [...t.warnings, ...warnings],
    async read(i) { checkIndex(i, length); return read(i) },
    close: async () => bytes.close?.(),
  }
}

/**
 * Finds the frames of a text file. `header` reads the lines before the atoms and returns the number of atom lines left to skip, or null
 * where no further frame starts. A last frame that is cut short is left out with a warning.
 */
export async function indexText(bytes: ByteSource, header: (l: Lines, frame: number) => Promise<number | null>, onProgress?: Progress): Promise<{ start: number[]; end: number[]; warnings: string[] }> {
  const l = new Lines(bytes), rest = breather(onProgress), start: number[] = [], end: number[] = [], warnings: string[] = []
  for (;;) {
    const at = l.at, n = await header(l, start.length)
    if (n === null) break
    if (!(await l.skip(n))) {
      if (!start.length) throw new Error('The file ends before its first frame does.')
      warnings.push(`The file ends inside frame ${start.length}, which is left out.`)
      break
    }
    start.push(at); end.push(l.at)
    await rest(l.at / bytes.size)
  }
  if (!start.length) throw new Error('No frames found.')
  return { start, end, warnings }
}

async function openXyz(bytes: ByteSource, onProgress?: Progress): Promise<FrameSource> {
  let n = 0
  const x = await indexText(bytes, async (l, f) => {
    let head = await l.line()
    while (head !== null && !head.trim()) head = await l.line()
    if (head === null) return null
    if (!/^\s*\d+\s*$/.test(head) || +head < 1) throw new Error(`Frame ${f + 1} should start with an atom count, but starts with "${head.trim().slice(0, 40)}".`)
    if (n && +head !== n) throw new Error(`Frame ${f + 1} has ${+head} atoms, but the first frame has ${n}. A changing atom count is not supported.`)
    n = +head
    return n + 1
  }, onProgress)
  const r = new XyzReader(), at = (i: number) => bytes.read(x.start[i], x.end[i])
  r.one(await at(0), 0)
  // A file that is still being written may stop in the middle of its last line.
  const last = x.start.length - 1, tail = await bytes.read(bytes.size - 1, bytes.size)
  if (last > 0 && !x.warnings.length && tail[0] !== 10) {
    try { r.one(await at(last), last) } catch { x.start.pop(); x.warnings.push(`The file ends inside frame ${last}, which is left out.`) }
  }
  return build(bytes, { ...r.t, warnings: [] }, x.start.length, x.warnings, async index => ({ index, ...r.one(await at(index), index) }))
}

async function openGro(bytes: ByteSource, onProgress?: Progress): Promise<FrameSource> {
  const x = await indexText(bytes, async l => {
    const title = await l.line(), n = await l.line()
    if (title === null || n === null || (!title.trim() && !n.trim())) return null
    if (!/^\s*\d+\s*$/.test(n)) throw new Error('The second line of a GRO file must be the number of atoms.')
    return +n + 1
  }, onProgress)
  const at = async (i: number) => { const b = await bytes.read(x.start[i], x.end[i]); return { g: parseGro(decode(b)), title: decode(b.subarray(0, 200)) } }
  const { g } = await at(0)
  return build(bytes, g, x.start.length, x.warnings, async index => {
    const { g: f, title } = await at(index), time = /\bt=\s*([-\d.eE+]+)/.exec(title.split('\n', 1)[0])?.[1]
    if (f.n !== g.n) throw new Error(`Frame ${index} has ${f.n} atoms, but the first frame has ${g.n}. A changing atom count is not supported.`)
    return { index, pos: f.pos, cell: makeCell(f.box), ...(time ? { time: +time } : {}) }
  })
}

/** Decides which of the files is the trajectory. A structure file is one itself, unless the other holds more than it does. */
export async function arrange(files: NamedFile[]): Promise<{ main: NamedFile; names?: NamedFile }> {
  if (files.length === 1) return { main: files[0] }
  if (files.length !== 2) throw new Error('Open one file, or a trajectory together with one file that names its atoms.')
  const rank = { xtc: 0, trr: 0, dcd: 0, dump: 1, xyz: 2, vasp: 2, dtrj: 2, pdb: 3, gro: 4, psf: 5, data: 5 }
  const [a, b] = await Promise.all(files.map(async f => rank[await formatOf(f)]))
  const [main, names, lead] = a <= b ? [files[0], files[1], a] : [files[1], files[0], b]
  if (lead > 1) throw new Error(`${main.name} already says what its atoms are. Open it alone.`)
  if (a === b) throw new Error('Both files are trajectories. Open one of them with a file that names its atoms.')
  return { main, names }
}

/** Opens the files of one trajectory, in any order: the trajectory, and where it needs one the file that names its atoms. */
export async function openFiles(files: { name: string; blob: Blob }[] | Iterable<File>, onProgress?: Progress): Promise<FrameSource> {
  const { main, names } = await arrange([...files].map(f => ({ name: f.name, bytes: fromBlob('blob' in f ? f.blob : f) })))
  return openSource(main, { topology: names && (await readTopology(names)), onProgress })
}
