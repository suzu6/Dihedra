import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, fromTrajectory, measureAll, parseAny, parseXyz, type FrameSource } from '../src/index.ts'

const root = fileURLToPath(new URL('..', import.meta.url)), tmp = mkdtempSync(join(tmpdir(), 'dihedra-large-'))
const run = (...a: string[]) => { const r = spawnSync(process.execPath, ['cli/dihedra.ts', ...a], { cwd: root, encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr } }
const file = (name: string, text: string) => { const p = join(tmp, name); writeFileSync(p, text); return p }
const XTC = 'test/data/water.xtc'
const expected = JSON.parse(readFileSync(join(root, 'test/data/expected.json'), 'utf8'))['water.xtc'] as { time: number; pos: number[] }[]
const n = expected[0].pos.length / 3
const names = (symbols: string[]) => `${symbols.length}\n\n${symbols.map((s, i) => `${s} ${i} 0 0`).join('\n')}\n`
const water = Array.from({ length: n }, (_, i) => (i % 3 ? 'H' : 'O'))

// The bundled MD, whose geometry is real: written as a LAMMPS dump in mixed order, and as names in the right and in a wrong order.
const ala = parseAny(readFileSync(join(root, 'examples/ala2.dtrj')))
const dump = file('ala.dump', [0, 1, 2].map(f => `ITEM: TIMESTEP\n${f}\nITEM: NUMBER OF ATOMS\n${ala.n}\nITEM: BOX BOUNDS ff ff ff\n-50 50\n-50 50\n-50 50\nITEM: ATOMS id type x y z\n` +
  Array.from({ length: ala.n }, (_, k) => (k * 5 + f) % ala.n).map(i => `${i + 1} 1 ${[0, 1, 2].map(c => ala.frames[f][3 * i + c].toFixed(5)).join(' ')}\n`).join('')).join(''))
const right = file('right.xyz', names(ala.symbols)), wrong = file('wrong.xyz', names([...ala.symbols.slice(3), ...ala.symbols.slice(0, 3)]))

test('measure reads an XTC with the time of the file, and agrees with coordinates read by MDAnalysis', () => {
  const top = file('water.xyz', names(water)), out = join(tmp, 'w.csv')
  const r = JSON.parse(run('measure', XTC, '0,1', '--top', top, '-o', out).out)
  const lines = readFileSync(out, 'utf8').trimEnd().split('\n')
  assert.equal(lines[0], 'frame,time_ps,distance_0-1_angstrom')
  assert.equal(lines.length, 1 + expected.length)
  lines.slice(1).forEach((l, f) => {
    const [frame, time, d] = l.split(',').map(Number), p = expected[f].pos
    assert.deepEqual([frame, time], [f, expected[f].time])
    assert.ok(Math.abs(d - Math.hypot(p[3] - p[0], p[4] - p[1], p[5] - p[2])) < 1e-3)
  })
  assert.equal(r.names.from, top)
  const part = run('measure', XTC, '0,1', '--top', top, '--frames', '1:3').out.trimEnd().split('\n')
  assert.deepEqual(part.slice(1), lines.slice(2, 4))
})

test('names for another number of atoms are refused', () => {
  const r = run('measure', XTC, '0,1', '--top', right)
  assert.deepEqual([r.code, r.out], [1, ''])
  assert.match(r.err, new RegExp(`has ${n} atoms, but the file that names them has 22`))
})

test('names in another order are noticed by the bonds of the hydrogens', () => {
  const good = JSON.parse(run('info', dump, '--top', right).out)
  assert.match(good.names.check, /12 of 12 hydrogens/)
  assert.deepEqual(good.notes.filter((s: string) => /order/.test(s)), [])
  const out = join(tmp, 'x.csv')
  const bad = JSON.parse(run('measure', dump, '4,6,8,14', '--top', wrong, '-o', out).out)
  assert.ok(bad.notes.some((s: string) => /different order of atoms/.test(s)), bad.notes.join('\n'))
  assert.match(run('atoms', dump, '--top', wrong).err, /different order of atoms/)
})

test('a file that names its own elements must agree with --top', () => {
  const own = file('own.xyz', `${ala.n}\n\n${ala.symbols.map((s, i) => `${s} ${ala.frames[0].slice(3 * i, 3 * i + 3).join(' ')}`).join('\n')}\n`)
  const r = run('info', own, '--top', wrong)
  assert.deepEqual([r.code, r.out], [1, ''])
  assert.match(r.err, /^Error: Atom 2 is H in .*own\.xyz, but \w+ in .*wrong\.xyz/)
  assert.equal(run('info', own, '--top', right).code, 0)
})

test('a LAMMPS dump in mixed order gives the same values as the original', () => {
  const rows = run('measure', dump, '4,6,8,14', '--top', right).out.trimEnd().split('\n').slice(1)
  const want = run('measure', 'examples/ala2.dtrj', '4,6,8,14', '--frames', '0:3').out.trimEnd().split('\n').slice(1)
  rows.forEach((l, f) => assert.ok(Math.abs(+l.split(',')[1] - +want[f].split(',')[1]) < 2e-3, `${l} ${want[f]}`))
  assert.equal(rows.length, 3)
})

test('one frame is read at a time, and the figure needs no more than its own', async () => {
  const t = parseXyz(Array.from({ length: 400 }, (_, f) => `2\n\nC 0 0 0\nC 0 0 ${1 + f / 1000}\n`).join('')), s = fromTrajectory(t)
  let open = 0, most = 0, reads = 0
  const slow: FrameSource = { ...s, async read(i) { most = Math.max(most, ++open); reads++; await null; open--; return s.read(i) } }
  await measureAll(slow, [[0, 1]])
  assert.deepEqual([most, reads], [1, 401])
  reads = 0
  const d = await describe(slow)
  assert.ok(reads <= 10)
  assert.match(d.looked, /10 of 400/)
})

test('repeated and uneven times are reported', async () => {
  const s = fromTrajectory(parseXyz(Array.from({ length: 4 }, () => '2\n\nC 0 0 0\nC 0 0 1.4\n').join('')))
  const timed = (ts: number[]): FrameSource => ({ ...s, read: async i => ({ ...(await s.read(i)), time: ts[i] }) })
  const { report } = await measureAll(timed([0, 10, 10, 20]), [[0, 1]])
  assert.match(report.notes[0], /from frame 1 \(10 ps\) to frame 2 \(10 ps\)/)
  assert.deepEqual((await measureAll(timed([0, 10, 20, 30]), [[0, 1]])).report.notes, [])
  assert.deepEqual((await describe(timed([5, 7, 9, 11]))).time, { unit: 'ps', first: 5, last: 11, perFrame: 2 })
  assert.equal((await describe(timed([0, 1, 2, 9]))).time!.perFrame, null)
})

test('spec takes the time from the file, and figures work on an XTC', () => {
  const top = file('w2.xyz', names(water)), spec = join(tmp, 'spec.json')
  assert.equal(run('spec', XTC, '0,1', '--top', top, '-o', spec).code, 0)
  const s = JSON.parse(readFileSync(spec, 'utf8'))
  assert.deepEqual(s.time, { perFrame: 2.5, unit: 'ps' })
  writeFileSync(spec, JSON.stringify({ ...s, frame: 2, view: { ...s.view, solvent: 'show' }, figure: { ...s.figure, panels: ['structure', 'timeseries', 'rdf'] } }))
  const r = JSON.parse(run('figure', XTC, spec, '--top', top, '-o', join(tmp, 'a.svg')).out)
  assert.match(r.caption, /frame 2 at 5 ps/)
  const g = JSON.parse(run('figure', XTC, spec, '--top', top, '-o', join(tmp, 'a.gif'), '--dpi', '40').out)
  assert.equal(g.pictures, 3)
})

test('--top cannot be overwritten', () => {
  const top = file('w3.xyz', names(water))
  assert.match(run('measure', XTC, '0,1', '--top', top, '-o', top).err, /is the input file/)
})
