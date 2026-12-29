import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeXtc, indexXtc } from '../src/read/xtc.ts'
import { fromMass, fromName, parseLammpsData, parsePsf } from '../src/read/topology.ts'
import { fromBytes, NeedsTopology, openSource, parseXyz, readTopology, toTrajectory, type FrameSource } from '../src/index.ts'
import { openFile } from '../src/node.ts'

type Expected = Record<string, { time: number; cell: number[] | null; pos: number[] }[]>
const path = (f: string) => fileURLToPath(new URL(`data/${f}`, import.meta.url))
const bytes = (f: string) => new Uint8Array(readFileSync(path(f)))
const expected: Expected = JSON.parse(readFileSync(path('expected.json'), 'utf8'))
const text = (s: string) => fromBytes(new TextEncoder().encode(s))
const plain = (n: number) => ({ n, symbols: Array<string>(n).fill('O'), warnings: [] })
const near = (a: ArrayLike<number>, b: ArrayLike<number>, e: number) => { assert.equal(a.length, b.length); for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) <= e, `[${i}] ${a[i]} ≈ ${b[i]}`) }

for (const name of Object.keys(expected)) test(`${name} agrees with MDAnalysis`, async () => {
  const want = expected[name]
  const s = await openSource({ name, bytes: fromBytes(bytes(name)) }, { topology: plain(want[0].pos.length / 3) })
  assert.equal(s.length, want.length)
  // Backwards, so nothing can depend on the order of reading.
  for (let i = want.length - 1; i >= 0; i--) {
    const f = await s.read(i)
    near(f.pos, want[i].pos, 2e-4)
    if (want[i].cell) near(f.cell!.m, want[i].cell!, 1e-4); else assert.equal(f.cell, null)
    if (!name.endsWith('.dcd')) assert.equal(f.time, want[i].time)
  }
})

test('XTC can stop after the atoms that are needed', async () => {
  const src = fromBytes(bytes('water.xtc')), x = await indexXtc(src), b = await src.read(x.start[1], x.start[2])
  const full = decodeXtc(b, 1).pos, part = decodeXtc(b, 1, 20).pos
  assert.deepEqual(part.subarray(0, 60), full.subarray(0, 60))
  assert.equal(part.at(-1), 0)
})

test('a file that is cut short keeps its complete frames, and damage is reported', async () => {
  for (const f of ['water.xtc', 'water.dcd', 'tiny.xtc']) {
    const b = bytes(f), n = expected[f][0].pos.length / 3
    for (const cut of [1, 30, 100]) {
      const s = await openSource({ name: f, bytes: fromBytes(b.subarray(0, b.length - cut)) }, { topology: plain(n) })
      assert.equal(s.length, 2); assert.match(s.warnings.join(), /ends inside frame 2/)
    }
    await assert.rejects(openSource({ name: f, bytes: fromBytes(b.subarray(0, 60)) }, { topology: plain(n) }), /no complete frame|header is damaged/)
  }
  const bad = bytes('water.xtc'), x = await indexXtc(fromBytes(bad))
  bad[x.start[1]] = 9
  await assert.rejects(indexXtc(fromBytes(bad)), /Frame 1 of the XTC file is damaged/)
})

test('coordinates without atoms ask for a second file, and a wrong one is refused', async () => {
  await assert.rejects(openFile(path('water.xtc')), NeedsTopology)
  await assert.rejects(openFile(path('water.xtc'), path('water.gro')), /has 120 atoms, but the file that names them has 12/)
  const s = await openFile(path('nocell.dcd'), path('water.gro'))
  assert.deepEqual(s.symbols.slice(0, 3), ['O', 'H', 'H'])
  assert.deepEqual([s.names![1], s.resnames![1]], ['HW1', 'SOL'])
  await s.close!()
})

test('GRO: coordinates, box and velocities in further columns', async () => {
  const atom = (i: number, x: string) => `    1SOL     O${String(i).padStart(5)}${x.padStart(9)}${'1.0000'.padStart(9)}${'-2.5000'.padStart(9)}  0.1  0.1  0.1`
  const frame = (t: number, x: string) => `box t= ${t}\n2\n${atom(1, x)}\n${atom(2, '0.5000')}\n 2.0 3.0 4.0 0 0 0.5 0 0 0\n`
  const s = await openSource({ name: 'a.gro', bytes: text(frame(0, '0.1000') + frame(5, '0.2000')) })
  const f = await s.read(1)
  assert.equal(f.time, 5)
  near(f.pos, [2, 10, -25, 5, 10, -25], 1e-5)
  near(f.cell!.m, [20, 0, 0, 5, 30, 0, 0, 0, 40], 1e-9)
})

test('XYZ frames are read one at a time, the same as all at once', async () => {
  let t = ''
  for (let f = 0; f < 5; f++) t += `2\nLattice="${10 + f} 0 0 0 10 0 0 0 10"\nPt ${f}.5 0 1\nO 1 ${'2'.repeat(f + 1)} 3\n`
  const all = parseXyz(t)
  for (const s of [await openSource({ name: 'a.xyz', bytes: text(t) }), await openSource({ name: 'a.xyz', bytes: text(t.trimEnd()) })]) {
    const got = await toTrajectory(s)
    assert.deepEqual([got.symbols, got.frames, got.cells], [all.symbols, all.frames, all.cells])
    assert.deepEqual((await s.read(3)).pos, all.frames[3])
  }
  const cut = await openSource({ name: 'a.xyz', bytes: text(t.slice(0, -8)) })
  assert.equal(cut.length, 4)
  const swapped = await openSource({ name: 'a.xyz', bytes: text(t.replace('Pt 3.5', 'Au 3.5')) })
  await assert.rejects(swapped.read(3), /Frame 4, atom 1 changed element/)
  await assert.rejects(openSource({ name: 'a.xyz', bytes: text(t + '3\n\nH 0 0 0\nH 0 0 0\nH 0 0 0\n') }), /changing atom count/)
})

test('a file on disk larger than the read block', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dihedra-'))
  try {
    const line = `C ${'1.0'.padStart(60)} 2 3\n`, n = 30_000
    await writeFile(join(dir, 'a.xyz'), Array.from({ length: 4 }, (_, f) => `${n}\nframe ${f}\n${line.repeat(n - 1)}H ${f} 0 0\n`).join(''))
    const s: FrameSource = await openFile(join(dir, 'a.xyz'))
    assert.equal(s.length, 4)
    for (const i of [2, 0, 3]) assert.equal((await s.read(i)).pos[3 * n - 3], i)
    await s.close!()
  } finally { await rm(dir, { recursive: true }) }
})

test('elements from masses and names', () => {
  assert.deepEqual([1.008, 3.024, 12.011, 15.9994, 58.6934, 63.546, 195.08, 196.97, 72].map(fromMass), ['H', 'H', 'C', 'O', 'Ni', 'Cu', 'Pt', 'Au', 'X'])
  const name: [string, string, string][] = [['CA', 'ALA', 'C'], ['CA', 'CA', 'Ca'], ['OW', 'SOL', 'O'], ['HW1', 'SOL', 'H'], ['NA', 'NA', 'Na'], ['NA+', 'NA+', 'Na'], ['NA', 'HEM', 'N'], ['PT', 'SLAB', 'Pt'], ['AU1', 'AUS', 'Au'], ['1HB', 'ALA', 'H'], ['CL', 'CL', 'Cl'], ['CD1', 'LEU', 'C']]
  for (const [a, r, e] of name) assert.equal(fromName(a, r), e, `${a} in ${r}`)
})

const DATA = `LAMMPS data file

3 atoms
2 atom types

0 10 xlo xhi

Masses

1 195.08 # Pt
2 15.999

Atoms # full

3 1 2 -0.8 1 1 9 0 0 0
1 1 1 0.0 1 1 1 0 0 0
2 1 1 0.0 1 1 3 0 0 0

Velocities

1 0 0 0
`
test('atoms from a LAMMPS data file and a PSF', async () => {
  const t = await readTopology({ name: 'slab.data', bytes: text(DATA) })
  assert.deepEqual([t.symbols, t.names], [['Pt', 'Pt', 'O'], ['Pt', 'Pt', '2']])
  assert.deepEqual(parseLammpsData(DATA.replace(' # full', '')).symbols, ['Pt', 'Pt', 'O'])
  assert.deepEqual(parseLammpsData(DATA.replace(' # full', ' # charge').replace(/^(\d) 1 (\d) /gm, '$1 $2 ')).symbols, ['Pt', 'Pt', 'O'])
  const psf = 'PSF\n\n       1 !NTITLE\n x\n\n       2 !NATOM\n       1 WAT  1    TIP3 OH2  OT    -0.834000       15.9994           0\n       2 WAT  1    TIP3 H1   HT     0.417000        1.0080           0\n\n'
  assert.deepEqual(parsePsf(psf).symbols, ['O', 'H'])
})

const DUMP = (step: number, rows: string, box = 'pp pp ff\n0 10\n0 20\n-5 25') => `ITEM: TIMESTEP\n${step}\nITEM: NUMBER OF ATOMS\n3\nITEM: BOX BOUNDS ${box}\nITEM: ATOMS ${rows}\n`
test('LAMMPS dump: any atom order, elements, box and boundaries', async () => {
  const s = await openSource({ name: 'a.lammpstrj', bytes: text(
    DUMP(0, 'id type element x y z fx\n7 2 O 7 0 1e1 9\n2 1 Pt 2 0 0 9\n5 1 Pt 5 0 0 9') + DUMP(100, 'id type element x y z fx\n5 1 Pt 5 1 0 9\n2 1 Pt 2 1 0 9\n7 2 O 7 1 -1 9')) })
  assert.deepEqual([s.length, s.symbols, s.names], [2, ['Pt', 'Pt', 'O'], ['1', '1', '2']])
  const [a, b] = [await s.read(0), await s.read(1)]
  assert.deepEqual([[...a.pos], [...b.pos]], [[2, 0, 0, 5, 0, 0, 7, 0, 10], [2, 1, 0, 5, 1, 0, 7, 1, -1]])
  assert.deepEqual([[...a.cell!.m], a.cell!.pbc], [[10, 0, 0, 0, 20, 0, 0, 0, 30], [true, true, false]])
})
test('LAMMPS dump: scaled coordinates in a tilted box', async () => {
  // Box 10 × 20 × 30 with xy = 4, xz = −3, yz = 2 from the origin (1, 2, 3). The bounds are those that LAMMPS writes.
  const s = await openSource({ name: 'a.dump', bytes: text(DUMP(0, 'id type xs ys zs\n1 1 0 0 0\n2 1 1 1 1\n3 1 0.5 0 0.5', 'xy xz yz pp pp pp\n-2 15 4\n2 24 -3\n3 33 2')) }, { topology: plain(3) })
  const f = await s.read(0)
  near(f.pos, [1, 2, 3, 12, 24, 33, 4.5, 3, 18], 1e-5)
  near(f.cell!.m, [10, 0, 0, 4, 20, 0, -3, 2, 30], 1e-9)
})
test('LAMMPS dump: missing elements are reported, and the data file supplies them', async () => {
  const file = { name: 'a.dump', bytes: text(DUMP(0, 'id type x y z\n3 2 0 0 0\n1 1 1 1 1\n2 1 0 0 1')) }
  const bare = await openSource(file)
  assert.deepEqual(bare.symbols, ['X', 'X', 'X']); assert.match(bare.warnings.join(), /no elements/)
  const s = await openSource(file, { topology: await readTopology({ name: 'slab.data', bytes: text(DATA) }) })
  assert.deepEqual([s.symbols, s.warnings], [['Pt', 'Pt', 'O'], []])
})
test('LAMMPS dump: an atom that comes or goes is refused', async () => {
  const s = await openSource({ name: 'a.dump', bytes: text(DUMP(0, 'id element x y z\n1 H 0 0 0\n2 H 1 1 1\n3 H 0 0 1') + DUMP(1, 'id element x y z\n1 H 0 0 0\n2 H 1 1 1\n4 H 0 0 1') + DUMP(2, 'id element x y z\n1 H 0 0 0\n2 H 1 1 1\n2 H 0 0 1')) })
  await assert.rejects(s.read(1), /atom 4 is not in the first frame/)
  await assert.rejects(s.read(2), /atom 2 appears twice/)
})

const XDAT = (fixed: boolean) => {
  const head = (a: number) => `slab\n 2.0\n ${a} 0 0\n 0 5 0\n 1 0 10\n Pt O_s\n 1 2\n`, at = (k: number, x: number) => `Direct configuration= ${k}\n ${x} 0 0\n 0.5 0.5 0.5\n 0 0 1\n`
  return head(5) + at(1, 0.1) + (fixed ? '' : head(6)) + at(2, 0.2)
}
test('VASP XDATCAR with a fixed and a changing cell, and POSCAR', async () => {
  for (const fixed of [true, false]) {
    const s = await openSource({ name: 'XDATCAR', bytes: text(XDAT(fixed)) })
    assert.deepEqual([s.length, s.symbols], [2, ['Pt', 'O', 'O']])
    const a = fixed ? 10 : 12, f = await s.read(1)
    near(f.cell!.m, [a, 0, 0, 0, 10, 0, 2, 0, 20], 1e-9)
    near(f.pos, [0.2 * a, 0, 0, a / 2 + 1, 5, 10, 2, 0, 20], 1e-5)
  }
  const p = await openSource({ name: 'POSCAR', bytes: text('x\n1.0\n10 0 0\n0 10 0\n0 0 10\nPt O\n1 1\nSelective dynamics\nCartesian\n1 2 3 T T F\n4 5 6 F F F\n\n0 0 0\n0 0 0\n') })
  assert.equal(p.length, 1)
  near((await p.read(0)).pos, [1, 2, 3, 4, 5, 6], 1e-6)
  await assert.rejects(openSource({ name: 'POSCAR', bytes: text('x\n1.0\n10 0 0\n0 10 0\n0 0 10\n1 1\nDirect\n0 0 0\n0 0 0\n') }), /does not name its elements/)
})
