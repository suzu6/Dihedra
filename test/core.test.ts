import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cellVolume, cellWidths, makeCell, minImage } from '../src/core/cell.ts'
import { chain, series, value } from '../src/core/measure.ts'
import { density, freeEnergy, KB, summary } from '../src/core/stats.ts'
import { findBonds, waterMask } from '../src/core/bonds.ts'
import { rdf } from '../src/core/rdf.ts'
import { packTrajectory, parsePdb, parseXyz, readXyz, unpackTrajectory } from '../src/core/parse.ts'
import type { Cell, Trajectory } from '../src/core/types.ts'

const near = (a: number, b: number, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} ≈ ${b}`)
let seed = 1
const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647)
const traj = (frames: number[][], symbols: string[], cell: Cell | null = null): Trajectory =>
  ({ n: symbols.length, symbols, frames: frames.map(f => Float32Array.from(f)), cells: frames.map(() => cell), warnings: [] })

test('distance, angle and signed dihedral', () => {
  near(value([[0, 0, 0], [3, 4, 0]]), 5)
  near(value([[1, 0, 0], [0, 0, 0], [0, 2, 0]]), 90)
  near(value([[1, 0, 0], [0, 0, 0], [-1, 0, 0]]), 180)
  // Looking from atom 2 to 3 (+z), going from +x to +y appears clockwise, so IUPAC calls it +90.
  near(value([[1, 0, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]]), 90)
  near(value([[1, 0, 0], [0, 0, 0], [0, 0, 1], [0, -1, 1]]), -90)
  near(value([[1, 0, 0], [0, 0, 0], [0, 0, 1], [1, 0, 1]]), 0)
  assert.ok(Number.isNaN(value([[0, 0, -1], [0, 0, 0], [0, 0, 1], [1, 0, 1]])), 'collinear dihedral is undefined')
})

test('minimum image equals brute force, also in very skewed cells', () => {
  for (const m of [[10, 0, 0, 0, 12, 0, 0, 0, 9], [10, 0, 0, 5, 8.66, 0, 0, 0, 14], [10, 0, 0, 7, 6, 0, -6, 5, 7]]) {
    const cell = makeCell(m)!
    const mi = minImage(cell)
    for (let t = 0; t < 300; t++) {
      const d = [0, 1, 2].map(() => (rnd() - 0.5) * 60)
      let best = Infinity
      for (let i = -12; i <= 12; i++) for (let j = -12; j <= 12; j++) for (let k = -12; k <= 12; k++)
        best = Math.min(best, Math.hypot(d[0] + i * m[0] + j * m[3] + k * m[6], d[1] + i * m[1] + j * m[4] + k * m[7], d[2] + i * m[2] + j * m[5] + k * m[8]))
      mi(d)
      near(Math.hypot(...d), best, 1e-9)
    }
  }
})

test('non-periodic directions are not wrapped', () => {
  const d = [9, 9, 9]
  minImage(makeCell([10, 0, 0, 0, 10, 0, 0, 0, 10], [true, true, false]))(d)
  assert.deepEqual(d, [-1, -1, 9])
})

test('measurements do not change when atoms are wrapped into the cell', () => {
  const m = [11, 0, 0, 3, 10, 0, -2, 1, 12]
  const cell = makeCell(m)!
  for (let t = 0; t < 100; t++) {
    const p = [[0, 0, 0]]
    for (let k = 0; k < 3; k++) p.push(p[k].map(v => v + (rnd() - 0.5) * 2))
    const moved = p.flatMap(q => { const [i, j, k] = [0, 1, 2].map(() => Math.floor(rnd() * 5) - 2); return q.map((v, x) => v + i * m[x] + j * m[3 + x] + k * m[6 + x]) })
    for (const a of [[0, 1], [0, 1, 2], [0, 1, 2, 3]]) near(value(chain(moved, a, minImage(cell))), value(a.map(i => p[i])), 1e-6)
  }
})

test('dihedral mean and spread are circular', () => {
  const s = summary([179, -179, 178, -178], 'dihedral')
  near(Math.abs(s.mean), 180, 1e-9)
  assert.ok(s.sd < 2)
  near(summary([1, 2, 3, 4], 'distance').sd, 1.2909944487)
})

test('density integrates to one and ±180° share a bin', () => {
  const v = Array.from({ length: 5000 }, () => rnd() * 360 - 180)
  near(density(v, [-180, 180], 72, true).reduce((a, b) => a + b * 5, 0), 1, 1e-12)
  const h = density([180, -180], [-180, 180], 4, true)
  assert.equal(h[0] * 90, 1)
})

test('free energy matches −kT ln of the population ratio, unvisited bins are NaN', () => {
  const x = [...Array(100).fill(0.5), ...Array(10).fill(1.5)]
  const F = freeEnergy(x, x, [0, 2], [0, 2], 2, 2, 300)
  near(F[0], 0); near(F[3], KB * 300 * Math.log(10), 1e-12); assert.ok(Number.isNaN(F[1]))
})

test('bonds cross the boundary, and match brute force in a random skewed box', () => {
  const small = makeCell([10, 0, 0, 0, 10, 0, 0, 0, 10])
  assert.deepEqual([...findBonds([0.2, 0, 0, 9.4, 0, 0], ['O', 'H'], small)], [0, 1])
  assert.equal(findBonds([0.2, 0, 0, 9.4, 0, 0], ['O', 'H'], null).length, 0)
  const cell = makeCell([20, 0, 0, 6, 18, 0, -5, 4, 19])!
  const n = 400, p = Array.from({ length: 3 * n }, () => rnd() * 40 - 10)
  const mi = minImage(cell)
  let expected = 0
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const d = [0, 1, 2].map(k => p[3 * j + k] - p[3 * i + k]); mi(d); const r = Math.hypot(...d); if (r < 1.92 && r > 0.4) expected++ }
  assert.equal(findBonds(p, Array(n).fill('C'), cell).length / 2, expected)
})

test('water is recognised, hydroxide and hydronium are not', () => {
  const mask = waterMask(Uint32Array.from([0, 1, 0, 2, 3, 4, 5, 6, 5, 7, 5, 8]), ['O', 'H', 'H', 'O', 'H', 'O', 'H', 'H', 'H'])
  assert.deepEqual([...mask], [1, 1, 1, 0, 0, 0, 0, 0, 0])
})

test('g(r) of an ideal gas is 1, for like and unlike pairs', () => {
  const cell = makeCell([20, 0, 0, 5, 19, 0, 2, -3, 21])!
  const n = 600
  const frames = Array.from({ length: 10 }, () => Array.from({ length: n }, () => { const f = [rnd(), rnd(), rnd()]; return [0, 1, 2].map(k => f[0] * cell.m[k] + f[1] * cell.m[3 + k] + f[2] * cell.m[6 + k]) }).flat())
  const t = traj(frames, Array.from({ length: n }, (_, i) => (i % 3 ? 'H' : 'O')), cell)
  for (const [a, b] of [['O', 'O'], ['O', 'H'], ['H', 'O']]) {
    const r = rdf(t, a, b, { bins: 8 })
    for (let k = 3; k < 8; k++) near(r.g[k], 1, 0.06)
    assert.ok(r.rmax <= Math.min(...cellWidths(cell.m)) / 2 + 1e-9)
  }
  assert.throws(() => rdf(traj(frames.slice(0, 1), t.symbols), 'O', 'O'), /periodic/)
  near(cellVolume(cell.m), 20 * 19 * 21, 1e-9)
})

const EXT = `2
Lattice="10 0 0 0 10 0 0 0 10" Properties=id:I:1:species:S:1:vel:R:3:pos:R:3 pbc="T T F"
1 O 9 9 9 0.5 -1.25e-1 +3
2 Cl 9 9 9 1 2 .5
2
Lattice="11 0 0 0 11 0 0 0 11" Properties=id:I:1:species:S:1:vel:R:3:pos:R:3 pbc="T T F"
1 O 9 9 9 1 1 1
2 Cl 9 9 9 2 2 2
`
test('extended XYZ: columns, per-frame cell, pbc flags', () => {
  const t = parseXyz(EXT)
  assert.deepEqual(t.symbols, ['O', 'Cl'])
  assert.deepEqual([...t.frames[0]], [0.5, -0.125, 3, 1, 2, 0.5])
  assert.deepEqual([t.cells[0]!.m[0], t.cells[1]!.m[0]], [10, 11])
  assert.deepEqual(t.cells[0]!.pbc, [true, true, false])
})

test('streaming gives the same result for every chunk size', async () => {
  const b = new TextEncoder().encode(EXT.trimEnd())
  for (let size = 1; size <= b.length; size += 7) {
    async function* chunks() { for (let i = 0; i < b.length; i += size) yield b.subarray(i, i + size) }
    const t = await readXyz(chunks())
    assert.equal(t.frames.length, 2)
    assert.deepEqual([...t.frames[1]], [1, 1, 1, 2, 2, 2])
  }
})

test('incremental reader never accepts a truncated number', async () => {
  const { XyzReader } = await import('../src/core/parse.ts')
  const b = new TextEncoder().encode('1\nc\nC 1.234 5.678 9.012\n1\nc\nC 1 2 3.456\n')
  for (let cut = 0; cut <= b.length; cut++) {
    const r = new XyzReader()
    const used = r.push(b.subarray(0, cut))
    r.push(b.subarray(used), true)
    assert.deepEqual(r.t.frames.map(f => [...f]), [[...Float32Array.of(1.234, 5.678, 9.012)], [...Float32Array.of(1, 2, 3.456)]])
  }
})

test('bad input is refused with a reason', () => {
  assert.throws(() => parseXyz('2\nc\nC 0 0 0\n'), /ends after 1 of 2/)
  assert.throws(() => parseXyz('1\nc\nC 0 x 0\n'), /not a number/)
  assert.throws(() => parseXyz('1\nc\nC 0 0 0\n2\nc\nC 0 0 0\nC 0 0 0\n'), /changing atom count/)
  assert.throws(() => parseXyz('2\nc\nC 0 0 0\nH 0 0 0\n2\nc\nH 0 0 0\nC 0 0 0\n'), /changed element/)
  const t = parseXyz('2\nc\nC 0 0 0\nH 0 0 1\n')
  assert.throws(() => series(t, { label: '', atoms: [0, 2] }), /out of range/)
})

test('PDB models, unit cell, and carbon alpha versus calcium', () => {
  const atom = (rec: string, name: string, z: string) => `${rec}    1 ${name} ALA A   1    ${'1.000'.padStart(8)}${'2.000'.padStart(8)}${z.padStart(8)}`
  const t = parsePdb(['CRYST1   20.000   30.000   40.000  90.00  90.00 120.00', 'MODEL 1', atom('ATOM  ', ' CA ', '3.000'), atom('HETATM', 'CA  ', '4.000'), 'ENDMDL', 'MODEL 2', atom('ATOM  ', ' CA ', '5.000'), atom('HETATM', 'CA  ', '6.000'), 'ENDMDL', 'END'].join('\n'))
  assert.deepEqual(t.symbols, ['C', 'Ca'])
  assert.equal(t.frames.length, 2)
  near(cellVolume(t.cells[0]!.m), 20 * 30 * 40 * Math.sin((120 * Math.PI) / 180), 1e-6)
})

test('packed files keep coordinates within half a step', () => {
  const t = parseXyz(EXT)
  const u = unpackTrajectory(packTrajectory(t))
  assert.deepEqual(u.symbols, t.symbols)
  assert.equal(u.cells[1]!.m[0], 11)
  t.frames.forEach((f, k) => f.forEach((v, i) => near(u.frames[k][i], v, 0.00051)))
})
