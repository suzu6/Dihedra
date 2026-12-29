#!/usr/bin/env node
import { createReadStream } from 'node:fs'
import { open, readFile, realpath, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { toPng } from './png.ts'
import { atomTable, buildFigure, describe, isPacked, measureAll, normalizeSpec, parseAny, parseAtoms, readXyz, type Trajectory } from '../src/index.ts'

const USAGE = `Usage:
  dihedra info    <trajectory>                          what the file contains, as JSON
  dihedra atoms   <trajectory> [filters]                one CSV row per atom, to find the indices to measure
      --molecule <number>  --element <symbol>  --name <atom name>  --resname <residue name>
  dihedra measure <trajectory> <i,j[,k[,l]]> …          2 atoms: distance, 3: angle, 4: dihedral; CSV to stdout
      -o <file.csv>        write the CSV there, and print a JSON report to check the result
  dihedra spec    <trajectory> [<i,j[,k[,l]]> …]        a complete figure spec with every default, as JSON to edit
  dihedra figure  <trajectory> <spec.json> -o fig.png   the same figure as the app, as .svg or .png, and a JSON report
      --dpi <number>       resolution of a PNG, 600 if not given; 150 is enough to look at

Trajectories: .xyz (plain or extended), .pdb, .dtrj. Atoms and frames are 0-based. Lengths are in angstrom, angles in degrees.
Results go to stdout, warnings and errors to stderr. Exit code 0: done, 1: the input is wrong, 2: the command is wrong.`

const PNG_ATOMS = 200_000
class UsageError extends Error {}
const OPTIONS: Record<string, string[]> = { info: [], atoms: ['molecule', 'element', 'name', 'resname'], measure: ['output'], spec: ['output'], figure: ['output', 'dpi'] }

async function load(path: string): Promise<Trajectory> {
  if (/\.(xtc|trr|dcd|nc|netcdf|h5|gro|lammpstrj)$/i.test(path)) throw new Error(`${path}: this format cannot be read yet. Convert it to extended XYZ or a multi-model PDB first, for example with MDAnalysis or MDTraj.`)
  const fh = await open(path)
  const head = new Uint8Array(8)
  await fh.read(head, 0, 8, 0)
  await fh.close()
  return isPacked(head) || !/\.(ext)?xyz$/i.test(path) ? parseAny(await readFile(path), path) : readXyz(createReadStream(path, { highWaterMark: 1 << 20 }))
}

/** Writes a result, but never over one of the files it was made from. */
async function save(out: string, data: string | Uint8Array, inputs: string[]): Promise<void> {
  const real = await realpath(out).catch(() => null)
  for (const i of inputs) if (real !== null && real === (await realpath(i))) throw new Error(`-o ${out} is the input file. Choose another name.`)
  await writeFile(out, data)
}

const csvCell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s)

async function main(argv: string[]): Promise<void> {
  const string = { type: 'string' } as const
  let args
  try {
    args = parseArgs({ args: argv, allowPositionals: true, options: { output: { ...string, short: 'o' }, molecule: string, element: string, name: string, resname: string, dpi: string, help: { type: 'boolean', short: 'h' } } })
  } catch (e) { throw new UsageError((e as Error).message) }
  const { values, positionals: [cmd, path, ...rest] } = args
  if (values.help) { console.log(USAGE); return }
  if (!cmd) throw new UsageError('Give a command.')
  if (!Object.hasOwn(OPTIONS, cmd)) throw new UsageError(`Unknown command "${cmd}".`)
  if (!path) throw new UsageError(`${cmd} needs a trajectory file.`)
  for (const k of Object.keys(values)) if (!OPTIONS[cmd].includes(k)) throw new UsageError(`${cmd} has no option --${k}.`)
  if (cmd === 'measure' && !rest.length) throw new UsageError('measure needs at least one list of atoms, such as 4,6,8,14.')
  if (cmd === 'figure' && (rest.length !== 1 || !values.output)) throw new UsageError('figure needs one spec file, and a name after -o.')
  if ((cmd === 'info' || cmd === 'atoms') && rest.length) throw new UsageError(`${cmd} takes one trajectory, but also got "${rest.join(' ')}".`)
  if (values.molecule !== undefined && !/^\d+$/.test(values.molecule)) throw new UsageError(`--molecule must be a number from 0, not "${values.molecule}".`)

  const png = /\.png$/i.test(values.output ?? '')
  if (cmd === 'figure' && !png && !/\.svg$/i.test(values.output!)) throw new UsageError(`figure writes .svg or .png, not "${values.output}".`)
  if (values.dpi !== undefined && !png) throw new UsageError('--dpi is only for .png. An SVG has no resolution.')
  const dpi = values.dpi === undefined ? 600 : /^\d+$/.test(values.dpi) ? +values.dpi : NaN
  if (!(dpi >= 30 && dpi <= 2400)) throw new UsageError(`--dpi must be a whole number from 30 to 2400, not "${values.dpi}".`)

  const t = await load(path)
  if (cmd === 'info') {
    console.log(JSON.stringify(describe(t), null, 2))
  } else if (cmd === 'atoms') {
    const { molecule, element, name, resname } = values
    const rows = atomTable(t, { molecule: molecule === undefined ? undefined : +molecule, element, name, resname })
    process.stdout.write(['index,element,name,resname,molecule,bonded', ...rows.map(r => [r.index, r.element, csvCell(r.name), csvCell(r.resname), r.molecule, r.bonded.join(' ')].join(','))].join('\n') + '\n')
    if (!rows.length) console.error('Warning: no atom passes all filters together.')
  } else if (cmd === 'measure') {
    const { csv, report } = measureAll(t, rest.map(a => parseAtoms(a, t.n)))
    if (values.output) {
      await save(values.output, csv, [path])
      console.log(JSON.stringify({ output: values.output, ...report }, null, 2))
    } else {
      process.stdout.write(csv)
      for (const n of report.notes) console.error(`Warning: ${n}`)
      for (const m of report.measurements) console.error(`${m.column}: mean ${m.mean}, SD ${m.sd}`)
    }
  } else if (cmd === 'spec') {
    const json = JSON.stringify(normalizeSpec({ measurements: rest.map(a => ({ label: a.replaceAll(',', '-'), atoms: parseAtoms(a, t.n) })) }, t), null, 2) + '\n'
    if (values.output) await save(values.output, json, [path])
    else process.stdout.write(json)
  } else {
    const spec = await readFile(rest[0], 'utf8').then(JSON.parse).catch(e => { throw new Error(`${rest[0]}: ${e.message}`) })
    // Pixels do not grow with the number of atoms, so a PNG may show far more of them than an SVG.
    let fig
    try { fig = buildFigure(t, normalizeSpec(spec, t), png ? { atomLimit: PNG_ATOMS } : {}) } catch (e) {
      throw /shows more than/.test((e as Error).message) && !png ? new Error(`${(e as Error).message} A .png may show ${PNG_ATOMS}.`) : e
    }
    const img = png ? await toPng(fig, dpi) : null
    await save(values.output!, img?.png ?? fig.svg, [path, rest[0]])
    console.log(JSON.stringify({
      output: values.output, widthMm: fig.widthMm, heightMm: +fig.heightMm.toFixed(1), ...(img ? { pixels: [img.width, img.height], dpi } : {}),
      caption: fig.caption, notes: [...t.warnings, ...fig.notes.map(n => `Left out: ${n}`), ...(img?.notes ?? [])],
    }, null, 2))
  }
}

// A reader such as `head` may close the pipe early. That is not a failure.
process.stdout.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EPIPE') process.exit(0); throw e })
main(process.argv.slice(2)).catch(e => {
  console.error(`Error: ${e.message}`)
  if (e instanceof UsageError) console.error(`\n${USAGE}`)
  process.exitCode = e instanceof UsageError ? 2 : 1
})
