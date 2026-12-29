import type { FrameSource } from '../core/source.ts'
import type { ByteSource, Progress } from './bytes.ts'
import { cellVolume, makeCell } from '../core/cell.ts'
import { toSymbol } from '../core/elements.ts'
import { build, indexText } from './open.ts'
import { Tokens, type Lines } from './text.ts'

type Head = { m: number[]; scale: number; symbols: string[] }

/** VASP XDATCAR, POSCAR or CONTCAR of VASP 5 or later. When the cell changes, XDATCAR repeats the header before every frame. */
export async function openVasp(bytes: ByteSource, onProgress?: Progress): Promise<FrameSource> {
  const heads: Head[] = [], skip: number[] = [], cartesian: boolean[] = []
  let n = 0, single = false
  const x = await indexText(bytes, async (l, f) => {
    // POSCAR and CONTCAR may go on with velocities, which are no further frame.
    if (single) return null
    let s = await l.line()
    while (s !== null && f && !s.trim()) s = await l.line()
    if (s === null) return null
    let h = heads.at(-1)
    if (!f || !/^\s*direct/i.test(s)) {
      h = await head(l, f)
      if (n && h.symbols.length !== n) throw new Error(`Frame ${f} has ${h.symbols.length} atoms, but the first frame has ${n}. A changing atom count is not supported.`)
      n = h.symbols.length
      s = (await l.line()) ?? ''
      if (/^\s*s/i.test(s)) s = (await l.line()) ?? ''
      single = !/configuration/i.test(s)
      if (!/^\s*[dck]/i.test(s)) throw new Error(`Frame ${f}: expected "Direct" or "Cartesian", but found "${s.trim().slice(0, 40)}".`)
    }
    heads.push(h!); cartesian.push(/^\s*[ck]/i.test(s)); skip.push(l.at)
    return n
  }, onProgress)
  const symbols = heads[0].symbols
  return build(bytes, { n, symbols, warnings: [] }, x.start.length, x.warnings, async index => {
    const { m, scale } = heads[index], t = new Tokens(await bytes.read(skip[index], x.end[index])), pos = new Float32Array(3 * n)
    for (let i = 0; i < n; i++) {
      const [a, b, c] = [t.number(), t.number(), t.number()]
      if (!Number.isFinite(a + b + c)) throw new Error(`Frame ${index}, atom ${i + 1}: expected three numbers.`)
      t.nextLine()
      for (let k = 0; k < 3; k++) pos[3 * i + k] = cartesian[index] ? [a, b, c][k] * scale : a * m[k] + b * m[3 + k] + c * m[6 + k]
    }
    return { index, pos, cell: makeCell(m) }
  })
}

/** The lines after the title: scale, three vectors, elements and counts. */
async function head(l: Lines, f: number): Promise<Head> {
  const row = async () => ((await l.line()) ?? '').trim().split(/\s+/)
  let [scale] = (await row()).map(Number)
  const m = [...(await row()).slice(0, 3), ...(await row()).slice(0, 3), ...(await row()).slice(0, 3)].map(Number)
  if (!scale || m.length !== 9 || !m.every(Number.isFinite)) throw new Error(`The cell before frame ${f} cannot be read.`)
  // A negative scale is the volume of the cell.
  if (scale < 0) scale = Math.cbrt(-scale / cellVolume(m))
  const names = await row()
  if (names.every(s => /^\d+$/.test(s))) throw new Error('This VASP file does not name its elements. Add a line with the symbols above the line with the counts, as VASP 5 does.')
  const counts = (await row()).map(Number)
  if (counts.length !== names.length || !counts.every(c => Number.isInteger(c) && c > 0)) throw new Error(`The atom counts before frame ${f} do not match the elements.`)
  // Names may carry the potential, as in Ti_pv or O/abc.
  return { m: m.map(v => v * scale), scale, symbols: names.flatMap((s, i) => Array<string>(counts[i]).fill(toSymbol(s.split(/[_/]/)[0]))) }
}
