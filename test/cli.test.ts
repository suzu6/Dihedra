import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { atomTable, bonding, buildFigure, describe, findBonds, fromTrajectory, measureAll, normalizeSpec, parseAny, parseAtoms, parseXyz, series, type Trajectory } from '../src/index.ts'
import { decode } from './gif.ts'
import { formula, molecules } from '../src/core/molecules.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const run = (...a: string[]) => { const r = spawnSync(process.execPath, ['cli/dihedra.ts', ...a], { cwd: root, encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr } }
const ALA = 'examples/ala2.dtrj', WATER = 'examples/ala2-water.dtrj'
const load = (f: string) => parseAny(readFileSync(join(root, f)))
const table = (t: Trajectory, f: Parameters<typeof atomTable>[1]) => atomTable(t, f, bonding(t, { pos: t.frames[0], cell: t.cells[0] }))
const tmp = mkdtempSync(join(tmpdir(), 'dihedra-'))

test('molecules are numbered by their first atom, whatever the order of the bonds', () => {
  const m = molecules(7, [5, 6, 4, 2, 2, 0, 6, 1])
  assert.deepEqual([[...m.of], m.count], [[0, 1, 0, 2, 0, 1, 1], 3])
  assert.equal(formula(['O', 'H', 'C', 'H', 'Cl']), 'CH2ClO')
  assert.equal(formula(['O', 'H', 'H']), 'H2O')
})

test('info tells apart the solute and the water, and gives the cell', () => {
  const d = JSON.parse(run('info', WATER).out)
  assert.deepEqual(d.molecules.kinds.map((k: any) => [k.formula, k.count, k.firstMolecule]), [['C6H12N2O2', 1, 0], ['H2O', 676, 1]])
  assert.equal(d.atoms, 22 + 3 * 676)
  assert.equal(d.periodic, 'all frames')
  assert.deepEqual(d.cell.angles, [90, 90, 90])
})

test('info reports skewed, changing and partly missing cells', async () => {
  const frame = (l: string) => `1\n${l}\nC 0 0 0\n`
  const d = await describe(fromTrajectory(parseXyz(frame('Lattice="10 0 0 5 8.660254 0 0 0 12"') + frame('Lattice="11 0 0 5 8.660254 0 0 0 12"'))))
  assert.deepEqual([d.cell!.lengths, d.cell!.angles, d.cell!.constant], [[10, 10, 12], [90, 90, 60], false])
  const partly = await describe(fromTrajectory(parseXyz(frame('Lattice="10 0 0 0 10 0 0 0 10"') + frame(''))))
  assert.equal(partly.periodic, 'some frames')
  assert.equal(partly.notes.length, 1)
})

test('atoms lists names and bonded neighbours, and filters combine', () => {
  const t = load(ALA)
  assert.deepEqual(table(t, { name: 'CA' }), [{ index: 8, element: 'C', name: 'CA', resname: 'ALA', molecule: 0, bonded: [6, 9, 10, 14] }])
  const rows = run('atoms', WATER, '--molecule', '1', '--element', 'O').out.trim().split('\n')
  assert.deepEqual(rows, ['index,element,name,resname,molecule,bonded', '22,O,O,HOH,1,23 24'])
  assert.throws(() => table(t, { molecule: 1 }), /numbered 0 to 0/)
  assert.throws(() => table(t, { element: 'Zn' }), /This file has H, C, O, N/)
  assert.throws(() => table(parseXyz('1\n\nC 0 0 0\n'), { name: 'CA' }), /no atom names/)
})

test('measure writes the values of the app, with units in the header', () => {
  const r = run('measure', ALA, '4,6,8,14', '5,17')
  const lines = r.out.trimEnd().split('\n')
  assert.equal(lines[0], 'frame,dihedral_4-6-8-14_deg,distance_5-17_angstrom')
  const t = load(ALA), phi = series(t, { label: '', atoms: [4, 6, 8, 14] }), d = series(t, { label: '', atoms: [5, 17] })
  assert.deepEqual(lines.slice(1), Array.from(phi, (v, f) => `${f},${v.toFixed(4)},${d[f].toFixed(4)}`))
  assert.equal(r.code, 0)
})

test('measure -o writes the same CSV and prints a report that names the atoms', () => {
  const out = join(tmp, 'a.csv')
  const report = JSON.parse(run('measure', ALA, '4,6,8,14', '-o', out).out)
  assert.equal(readFileSync(out, 'utf8'), run('measure', ALA, '4,6,8,14').out)
  assert.deepEqual(report.measurements[0].atoms.map((a: any) => a.name), ['C', 'N', 'CA', 'C'])
  assert.deepEqual(report.measurements[0].bonded, [true, true, true])
  assert.deepEqual(report.notes, [])
})

test('the report points at chains that are not bonded, and at undefined values', async () => {
  const t = load(ALA)
  assert.match((await measureAll(fromTrajectory(t), [[4, 6, 8, 15]])).report.notes[0], /8-15 not bonded/)
  assert.ok(findBonds(t.frames[0], t.symbols, null).length)
  const line = parseXyz('4\n\nC 0 0 0\nC 0 0 1.4\nC 0 0 2.8\nC 1 0 3.5\n')
  const { csv, report } = await measureAll(fromTrajectory(line), [[0, 1, 2, 3]])
  assert.match(csv, /\n0,NaN\n/)
  assert.equal(report.measurements[0].mean, null)
  assert.match(report.notes[0], /undefined in 1 of 1/)
})

test('lists that could silently measure another atom are refused, with what to write instead', () => {
  for (const s of ['4,,6', '4,6,', '', '4, 6', '4,-6', '4,0x6', '4,6.5']) assert.throws(() => parseAtoms(s, 22), /not a list of atoms/, s)
  assert.throws(() => parseAtoms('4,30', 22), /from 0 to 21\.$/)
  assert.throws(() => parseAtoms('4,22', 22), /1-based/)
  assert.throws(() => parseAtoms('4,4', 22), /twice/)
  assert.throws(() => parseAtoms('4', 22), /has 1 atom\./)
})

test('exit codes: 1 for wrong input, 2 for a wrong command, and nothing on stdout', () => {
  const cases: [number, RegExp, string[]][] = [
    [1, /from 0 to 21/, ['measure', ALA, '4,30']],
    [1, /holds only coordinates. Add --top/, ['info', 'test/data/water.xtc']],
    [2, /at least one list/, ['measure', ALA]],
    [2, /Unknown command "inspect"/, ['inspect', ALA]],
    [2, /no option --name/, ['info', ALA, '--name', 'CA']],
    [2, /writes .svg, .png or .gif/, ['figure', ALA, 'examples/ramachandran.json', '-o', 'a.jpg']],
    [2, /only for .png and .gif/, ['figure', ALA, 'examples/ramachandran.json', '-o', 'a.svg', '--dpi', '150']],
    [2, /from 30 to 2400/, ['figure', ALA, 'examples/ramachandran.json', '-o', 'a.png', '--dpi', '9999']],
    [2, /--frames is only for .gif/, ['figure', ALA, 'examples/ramachandran.json', '-o', 'a.png', '--frames', '0:2']],
    [2, /from 1 to 50/, ['figure', ALA, 'examples/ramachandran.json', '-o', 'a.gif', '--fps', '0']],
    [1, /frames 0 to 1700/, ['figure', ALA, 'examples/ramachandran.json', '-o', 'a.gif', '--frames', '0:1702']],
    [2, /after -o/, ['figure', ALA, 'examples/ramachandran.json']],
  ]
  for (const [code, why, a] of cases) { const r = run(...a); assert.equal(r.code, code, a.join(' ')); assert.match(r.err, why); assert.equal(r.out, '') }
})

test('spec prints every setting, and figure accepts it unchanged', () => {
  const p = join(tmp, 'spec.json')
  assert.equal(run('spec', ALA, '4,6,8,14', '-o', p).code, 0)
  const s = JSON.parse(readFileSync(p, 'utf8'))
  assert.deepEqual(s, JSON.parse(run('spec', ALA, '4,6,8,14').out))
  assert.deepEqual([s.measurements[0].atoms, s.figure.width, s.view.style], [[4, 6, 8, 14], 178, 'flat'])
  assert.equal(run('figure', ALA, p, '-o', join(tmp, 'spec.svg')).code, 0)
})

test('figure writes a PNG in printed size, the same every time, with only the bundled font', () => {
  const spec = join(tmp, 'all.json'), out = join(tmp, 'all.png')
  writeFileSync(spec, JSON.stringify({ measurements: [{ label: 'φ', atoms: [4, 6, 8, 14] }, { label: 'd', atoms: [5, 17] }], view: { solvent: 'hide' }, figure: { width: 85, panels: ['structure', 'timeseries', 'distribution', 'fes', 'rdf'] } }))
  const r = JSON.parse(run('figure', WATER, spec, '-o', out, '--dpi', '150').out)
  assert.deepEqual(r.notes, [])
  const b = readFileSync(out)
  assert.equal(b.toString('latin1', 1, 4), 'PNG')
  assert.deepEqual([b.readUInt32BE(16), b.readUInt32BE(20)], r.pixels)
  assert.equal(r.pixels[0], Math.round((85 / 25.4) * 150))
  assert.deepEqual([b.toString('latin1', 37, 41), b.readUInt32BE(41)], ['pHYs', Math.round(150 / 0.0254)])
  run('figure', WATER, spec, '-o', out, '--dpi', '150')
  assert.ok(b.equals(readFileSync(out)))
})

test('figure writes a GIF that runs through the chosen frames', () => {
  const spec = join(tmp, 'gif.json'), out = join(tmp, 'a.gif')
  writeFileSync(spec, JSON.stringify({ measurements: [{ label: 'φ', atoms: [4, 6, 8, 14] }], figure: { width: 85, panels: ['structure', 'timeseries'] } }))
  const r = JSON.parse(run('figure', ALA, spec, '-o', out, '--frames', '10:40:10', '--fps', '5', '--dpi', '72').out)
  assert.deepEqual([r.pictures, r.firstFrame, r.lastFrame, r.fps, r.notes], [3, 10, 30, 5, []])
  const g = decode(readFileSync(out))
  assert.deepEqual([g.w, g.h, g.delays], [...r.pixels, [20, 20, 20]])
  assert.ok(!Buffer.from(g.pictures[0]).equals(g.pictures[1]) && !Buffer.from(g.pictures[1]).equals(g.pictures[2]))
  writeFileSync(spec, '{"figure":{"panels":["rdf"]}}')
  assert.match(run('figure', WATER, spec, '-o', out).err, /Nothing in this figure moves/)
})

test('characters outside the bundled font are reported', () => {
  const spec = join(tmp, 'ja.json')
  writeFileSync(spec, '{"measurements":[{"label":"角度","atoms":[4,6,8]}],"figure":{"panels":["distribution"]}}')
  assert.match(JSON.parse(run('figure', ALA, spec, '-o', join(tmp, 'ja.png'), '--dpi', '72').out).notes[0], /not in the bundled font/)
})

test('an SVG leaves out a crowded structure and names the way out, a PNG draws it', () => {
  const p = join(tmp, 'big.xyz'), spec = join(tmp, 'big.json')
  writeFileSync(p, `8000\n\n${Array.from({ length: 8000 }, (_, i) => `Cu ${(i % 20) * 2.5} ${(Math.floor(i / 20) % 20) * 2.5} ${Math.floor(i / 400) * 2.5}`).join('\n')}\n`)
  writeFileSync(spec, '{"figure":{"panels":["structure"]}}')
  assert.match(JSON.parse(run('figure', p, spec, '-o', join(tmp, 'big.svg')).out).notes[0], /^Left out: .*A \.png may show 200000/)
  assert.deepEqual(JSON.parse(run('figure', p, spec, '-o', join(tmp, 'big.png'), '--dpi', '72').out).notes, [])
})

test('molecules on a surface: read frame by frame, the figure is the one made from memory, and it moves in a GIF', () => {
  const CO2 = 'examples/co2-graphene.dtrj', spec = 'examples/adsorption.json', svg = join(tmp, 'co2.svg'), t = load(CO2)
  const r = JSON.parse(run('figure', CO2, spec, '-o', svg).out)
  const fig = buildFigure(t, normalizeSpec(JSON.parse(readFileSync(join(root, spec), 'utf8')), t))
  assert.equal(readFileSync(svg, 'utf8'), fig.svg)
  assert.equal(r.caption, fig.caption)
  // Without the structure, only the line at the frame can differ between the pictures.
  const plots = join(tmp, 'co2.json'), gif = join(tmp, 'co2.gif')
  writeFileSync(plots, '{"adsorption":{},"figure":{"panels":["heights","coverage"]}}')
  const g = JSON.parse(run('figure', CO2, plots, '-o', gif, '--frames', '0:300:150', '--dpi', '72').out), { pictures } = decode(readFileSync(gif))
  assert.deepEqual([g.pictures, pictures.length, g.notes], [2, 2, []])
  assert.notDeepEqual(pictures[0], pictures[1])
  // Without a surface, a figure keeps its other panels, and the report says why these are missing.
  writeFileSync(plots, '{"adsorption":{},"figure":{"panels":["structure","heights"]}}')
  const none = run('figure', ALA, plots, '-o', join(tmp, 'none.svg'))
  assert.equal(none.code, 0)
  assert.match(JSON.parse(none.out).notes[0], /^Left out: Adsorption needs the unit cell/)
})

test('the input is never overwritten', () => {
  const p = join(tmp, 'in.xyz')
  writeFileSync(p, '2\n\nC 0 0 0\nC 0 0 1\n')
  assert.match(run('measure', p, '0,1', '-o', p).err, /is the input file/)
  assert.equal(readFileSync(p, 'utf8'), '2\n\nC 0 0 0\nC 0 0 1\n')
  const spec = join(tmp, 's.svg'), svg = join(tmp, 'f.svg')
  copyFileSync(join(root, 'examples/ramachandran.json'), spec)
  assert.match(run('figure', ALA, spec, '-o', spec).err, /is the input file/)
  assert.equal(run('figure', ALA, spec, '-o', svg).code, 0)
  assert.ok(existsSync(svg))
})
