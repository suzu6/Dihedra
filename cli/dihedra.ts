#!/usr/bin/env node
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { parseFrames, parseRange, toGif } from './movie.ts'
import { adsorptionFor, openTrajectory, propertiesFor, rdfOf, sparse } from './open.ts'
import { toPng } from './png.ts'
import { atomTable, bonding, buildFigure, checkNames, describe, measureAll, NAMES_WARNING, normalizeSpec, parseAtoms, seriesFrom } from '../src/index.ts'

const USAGE = `Usage:
  dihedra info    <trajectory>                          what the file contains, as JSON
  dihedra atoms   <trajectory> [filters]                one CSV row per atom, to find the indices to measure
      --molecule <number>  --element <symbol>  --name <atom name>  --resname <residue name>
  dihedra measure <trajectory> <i,j[,k[,l]]> …          2 atoms: distance, 3: angle, 4: dihedral; CSV to stdout
      -o <file.csv>        write the CSV there, and print a JSON report to check the result
      --frames <a:b:step>  only these frames, b not included
  dihedra spec    <trajectory> [<i,j[,k[,l]]> …]        a complete figure spec with every default, as JSON to edit
  dihedra figure  <trajectory> <spec.json> -o fig.png   the same figure as the app, and a JSON report
      "adsorption": {} in the spec adds the panels for molecules on a surface
      "average": {"start": 60, "stop": 300} takes all means from frames 60 to 299, and shades them
      "properties": ["density", "rmsd", "file:energy"] in the spec and "properties" in figure.panels add them against time
      -o ends in .svg, .png or .gif. A GIF shows the figure over time, with the frame marked in the plots against time
      --dpi <number>       600 for .png and 100 for .gif if not given; 150 is enough to look at
      --frames <a:b:step>  frames of a GIF, b not included; if not given, evenly spread and at most 200
      --fps <number>       pictures per second of a GIF, 1 to 50, 10 if not given

  --top <file>             for every command: a GRO, PDB, PSF, XYZ or LAMMPS data file that names the atoms.
                           XTC, TRR and DCD need one, because they hold only coordinates

Trajectories: XYZ (plain or extended), PDB, GRO, XTC, TRR, DCD, LAMMPS text dump, XDATCAR, DTRJ. They are read one frame at a
time, so they may be larger than memory (not PDB and DTRJ). Atoms and frames are 0-based. Lengths are in angstrom, angles in degrees.
Results go to stdout, warnings and errors to stderr. Exit code 0: done, 1: the input is wrong, 2: the command is wrong.`

const PIXEL_ATOMS = 200_000
class UsageError extends Error {}
const OPTIONS: Record<string, string[]> = { info: ['top'], atoms: ['top', 'molecule', 'element', 'name', 'resname'], measure: ['top', 'output', 'frames'], spec: ['top', 'output'], figure: ['top', 'output', 'dpi', 'frames', 'fps'] }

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
    args = parseArgs({ args: argv, allowPositionals: true, options: { top: string, output: { ...string, short: 'o' }, molecule: string, element: string, name: string, resname: string, dpi: string, frames: string, fps: string, help: { type: 'boolean', short: 'h' } } })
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

  const type = cmd === 'figure' ? /\.(svg|png|gif)$/i.exec(values.output!)?.[1].toLowerCase() : undefined
  if (cmd === 'figure' && !type) throw new UsageError(`figure writes .svg, .png or .gif, not "${values.output}".`)
  if (values.dpi !== undefined && type === 'svg') throw new UsageError('--dpi is only for .png and .gif. An SVG has no resolution.')
  if (cmd === 'figure') for (const k of ['frames', 'fps'] as const) if (values[k] !== undefined && type !== 'gif') throw new UsageError(`--${k} is only for .gif.${k === 'frames' ? ' For one picture, set "frame" in the spec.' : ''}`)
  const fps = values.fps === undefined ? 10 : /^\d+(\.\d+)?$/.test(values.fps) ? +values.fps : NaN
  if (!(fps >= 1 && fps <= 50)) throw new UsageError(`--fps must be a number from 1 to 50, not "${values.fps}".`)
  const dpi = values.dpi === undefined ? (type === 'gif' ? 100 : 600) : /^\d+$/.test(values.dpi) ? +values.dpi : NaN
  if (!(dpi >= 30 && dpi <= 2400)) throw new UsageError(`--dpi must be a whole number from 30 to 2400, not "${values.dpi}".`)

  const inputs = [path, ...(values.top ? [values.top] : []), ...(cmd === 'figure' ? rest : [])]
  const source = await openTrajectory(path, values.top)
  try {
    // Checked before anything is written, because a wrong order of atoms would make every number wrong without an error.
    const first = await source.read(0), top = bonding(source, first)
    const names = values.top ? checkNames(source, top) : null
    if (names?.suspicious) source.warnings.push(NAMES_WARNING)
    const from = names ? { names: { from: values.top, check: names.result } } : {}

    if (cmd === 'info') {
      console.log(JSON.stringify({ ...(await describe(source, first, top)), ...from }, null, 2))
    } else if (cmd === 'atoms') {
      const { molecule, element, name, resname } = values
      const rows = atomTable(source, { molecule: molecule === undefined ? undefined : +molecule, element, name, resname }, top)
      process.stdout.write(['index,element,name,resname,molecule,bonded', ...rows.map(r => [r.index, r.element, csvCell(r.name), csvCell(r.resname), r.molecule, r.bonded.join(' ')].join(','))].join('\n') + '\n')
      for (const w of source.warnings) console.error(`Warning: ${w}`)
      if (!rows.length) console.error('Warning: no atom passes all filters together.')
    } else if (cmd === 'measure') {
      const lists = rest.map(a => parseAtoms(a, source.n))
      const { csv, report } = await measureAll(source, lists, values.frames === undefined ? {} : parseRange(values.frames, source.length), top)
      if (values.output) {
        await save(values.output, csv, inputs)
        console.log(JSON.stringify({ output: values.output, ...from, ...report }, null, 2))
      } else {
        process.stdout.write(csv)
        for (const n of report.notes) console.error(`Warning: ${n}`)
        for (const m of report.measurements) console.error(`${m.column}: mean ${m.mean}, SD ${m.sd}`)
      }
    } else if (cmd === 'spec') {
      const measurements = rest.map(a => ({ label: a.replaceAll(',', '-'), atoms: parseAtoms(a, source.n) }))
      // The time axis of a figure starts at 0, so the time of the file is used only if it does too.
      const { time } = await describe(source, first, top)
      const json = JSON.stringify(normalizeSpec({ measurements, ...(time?.first === 0 && time.perFrame ? { time: { perFrame: time.perFrame, unit: 'ps' } } : {}) }, await sparse(source)), null, 2) + '\n'
      if (values.output) await save(values.output, json, inputs)
      else process.stdout.write(json)
      for (const w of source.warnings) console.error(`Warning: ${w}`)
    } else {
      const raw = await readFile(rest[0], 'utf8').then(JSON.parse).catch(e => { throw new Error(`${rest[0]}: ${e.message}`) })
      const t = await sparse(source), spec = normalizeSpec(raw, t), notes = [...source.warnings]
      const chosen = type === 'gif' ? parseFrames(values.frames, source.length) : null
      const pre: Parameters<typeof buildFigure>[2] = {
        series: await seriesFrom(source, spec.measurements), adsorption: await adsorptionFor(source, spec), properties: await propertiesFor(source, spec),
        // Pixels do not grow with the number of atoms, so a PNG may show far more of them than an SVG.
        atomLimit: type === 'svg' ? undefined : PIXEL_ATOMS,
      }
      await t.load(spec.frame)
      if (spec.figure.panels.includes('rdf')) {
        const r = await rdfOf(source, spec)
        if (r instanceof Error) { notes.push(`Left out: ${r.message}`); spec.figure.panels = spec.figure.panels.filter(p => p !== 'rdf') } else pre.rdf = r
      }
      let fig, img, more: Record<string, unknown> = {}
      if (chosen) {
        const { frames } = chosen
        img = await toGif(t, spec, pre, frames, fps, dpi)
        fig = img.fig
        more = { pictures: frames.length, firstFrame: frames[0], lastFrame: frames.at(-1), fps: img.fps }
      } else {
        fig = buildFigure(t, spec, pre)
        if (type === 'png') img = await toPng(fig, dpi)
      }
      // Remarks about the surface come with a result. Everything else in the notes explains a missing panel.
      const remarks = pre.adsorption instanceof Error ? [] : (pre.adsorption?.notes ?? [])
      const hint = (n: string) => (type === 'svg' && /shows more than/.test(n) ? `${n} A .png may show ${PIXEL_ATOMS}.` : n)
      notes.push(...fig.notes.map(n => (remarks.includes(n) || / (still drifts within|has not settled at the start of) the averaged frames: /.test(n) ? n : `Left out: ${hint(n)}`)), ...(img?.notes ?? []), ...(chosen?.notes ?? []))
      await save(values.output!, img?.data ?? fig.svg, inputs)
      console.log(JSON.stringify({
        output: values.output, widthMm: fig.widthMm, heightMm: +fig.heightMm.toFixed(1), ...(img ? { pixels: img.pixels, dpi } : {}), ...more, ...from,
        caption: fig.caption, notes,
      }, null, 2))
    }
  } finally { await source.close?.() }
}

// A reader such as `head` may close the pipe early. That is not a failure.
process.stdout.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EPIPE') process.exit(0); throw e })
main(process.argv.slice(2)).catch(e => {
  console.error(`Error: ${e.message}`)
  if (e instanceof UsageError) console.error(`\n${USAGE}`)
  process.exitCode = e instanceof UsageError ? 2 : 1
})
