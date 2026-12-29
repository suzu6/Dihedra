#!/usr/bin/env node
import { createReadStream } from 'node:fs'
import { open, readFile, writeFile } from 'node:fs/promises'
import { buildFigure, isPacked, normalizeSpec, parseAny, readXyz, series, summary, kindOf, type Trajectory } from '../src/index.ts'

const USAGE = `Usage:
  dihedra info    <trajectory>
  dihedra measure <trajectory> <i,j[,k[,l]]> …          CSV to stdout, one column per measurement
  dihedra figure  <trajectory> <spec.json> -o fig.svg   the same figure as the app

Trajectories: .xyz (plain or extended), .pdb, .dtrj. Atom indices are 0-based.`

async function load(path: string): Promise<Trajectory> {
  const fh = await open(path)
  const head = new Uint8Array(8)
  await fh.read(head, 0, 8, 0)
  await fh.close()
  return isPacked(head) || !/\.(ext)?xyz$/i.test(path) ? parseAny(await readFile(path), path) : readXyz(createReadStream(path, { highWaterMark: 1 << 20 }))
}

async function main([cmd, path, ...rest]: string[]): Promise<void> {
  if (!cmd || !path || !['info', 'measure', 'figure'].includes(cmd)) { console.error(USAGE); process.exitCode = 2; return }
  const t = await load(path)
  for (const w of t.warnings) console.error(`Warning: ${w}`)
  if (cmd === 'info') {
    const count: Record<string, number> = {}
    for (const s of t.symbols) count[s] = (count[s] ?? 0) + 1
    console.log(JSON.stringify({ atoms: t.n, frames: t.frames.length, elements: count, cell: t.cells[0] && Array.from(t.cells[0].m), pbc: t.cells[0]?.pbc ?? null }, null, 2))
  } else if (cmd === 'measure') {
    const ms = rest.map(a => ({ label: a.replaceAll(',', '-'), atoms: a.split(',').map(Number) }))
    if (!ms.length) throw new Error('Give at least one list of atoms, such as 4,6,8.')
    const vs = ms.map(m => series(t, m))
    console.log(['frame', ...ms.map(m => `${kindOf(m)}_${m.label}`)].join(','))
    for (let f = 0; f < t.frames.length; f++) console.log([f, ...vs.map(v => v[f].toFixed(4))].join(','))
    ms.forEach((m, i) => { const q = summary(vs[i], kindOf(m)); console.error(`${kindOf(m)} ${m.label}: mean ${q.mean.toFixed(3)}, SD ${q.sd.toFixed(3)}`) })
  } else {
    const o = rest.indexOf('-o')
    const out = o >= 0 ? rest[o + 1] : 'figure.svg'
    if (!rest[0] || o === 0 || !out) throw new Error('Give a spec file, and a name after -o.')
    const fig = buildFigure(t, normalizeSpec(JSON.parse(await readFile(rest[0], 'utf8')), t))
    await writeFile(out, fig.svg)
    for (const n of fig.notes) console.error(`Left out: ${n}`)
    console.error(`${out}: ${fig.widthMm} × ${fig.heightMm.toFixed(0)} mm\n${fig.caption}`)
  }
}
main(process.argv.slice(2)).catch(e => { console.error(`Error: ${e.message}`); process.exitCode = 1 })
