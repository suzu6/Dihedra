import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { adsorbed, adsorption, adsorptionOf, buildFigure, fromTrajectory, normalizeSpec, parseAny, type AdsorptionOptions, type Cell, type Trajectory } from '../src/index.ts'

const close = (a: number, b: number, tol = 1e-3, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} is not ${b}`)
const rad = (d: number) => (d * Math.PI) / 180

/** Two square layers of gold 2.88 Å apart between neighbours and 2.4 Å between layers, in the plane of cell vectors 0 and 1. */
const N = 5, A = 2.88, LZ = 30
type Mol = { h: number; side?: 1 | -1; tilt?: number; turn?: number }
/** CO2 with its centre at height h over a face, tilted by `tilt` degrees from the outward normal. */
function frame(ms: Mol[], cell: number[], shift = [0, 0, 0], ripple = 0): Float32Array {
  const p: number[] = []
  for (const z of [0, 2.4]) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) p.push(i * A, j * A, z + (i === N - 1 ? 0 : i % 2 ? ripple : -ripple))
  ms.forEach(({ h, side = 1, tilt = 90, turn = 0 }, k) => {
    const c = [(k % N) * A + 1, ((k * 2) % N) * A + 1, side > 0 ? 2.4 + h : -h], s = Math.sin(rad(tilt))
    const d = [s * Math.cos(rad(turn)), s * Math.sin(rad(turn)), side * Math.cos(rad(tilt))].map(x => x * 1.16)
    p.push(...c, ...c.map((x, a) => x + d[a]), ...c.map((x, a) => x - d[a]))
  })
  // Move everything, then wrap every atom on its own, as many programs write it.
  const [a, b, c] = [cell.slice(0, 3), cell.slice(3, 6), cell.slice(6, 9)]
  for (let i = 0; i < p.length; i += 3) {
    let q = [p[i] + shift[0], p[i + 1] + shift[1], p[i + 2] + shift[2]]
    const w = Math.floor(q[2] / c[2]); q = q.map((x, k) => x - w * c[k])
    const v = Math.floor(q[1] / b[1]); q = q.map((x, k) => x - v * b[k])
    const u = Math.floor(q[0] / a[0]); q = q.map((x, k) => x - u * a[k])
    p[i] = q[0]; p[i + 1] = q[1]; p[i + 2] = q[2]
  }
  return Float32Array.from(p)
}
function traj(fs: Float32Array[], m: number[]): Trajectory {
  const n = fs[0].length / 3, cell: Cell = { m: Float64Array.from(m), pbc: [true, true, true] }
  return { n, symbols: Array.from({ length: n }, (_, i) => (i < 2 * N * N ? 'Au' : (i - 2 * N * N) % 3 ? 'O' : 'C')), frames: fs, cells: fs.map(() => cell), warnings: [] }
}
const box = [N * A, 0, 0, 0, N * A, 0, 0, 0, LZ], skew = [N * A, 0, 0, 3, N * A, 0, 5, -4, LZ]
const run = (t: Trajectory, o: Partial<AdsorptionOptions> = {}) => adsorption(fromTrajectory(t), o)
const FIRST = 2 * N * N

test('heights are right on both faces, wherever the slab is, also in a skewed cell and when atoms are wrapped one by one', async () => {
  const ms: Mol[] = [{ h: 3.2 }, { h: 3.4, side: -1, turn: 40 }, { h: 9 }, { h: 12.55, side: -1, tilt: 20 }]
  for (const cell of [box, skew]) for (const z of [0, 1.3, 11, 28.7, 29.9, -47]) {
    const t = traj([frame(ms, cell), frame(ms, cell, [4, 7, z])], cell)
    const a = await run(t, { track: ms.map((_, i) => FIRST + 3 * i + 1), cutoff: 5 })
    a.tracks.forEach((k, i) => k.height.forEach(h => close(h, ms[i].h, 2e-3, `z ${z}`)))
    assert.deepEqual([...adsorbed(a).count], [2, 2])
    assert.deepEqual([a.species, a.molecules, a.sides, a.referenceAtoms], ['CO2', 4, 2, [25, 25]])
    close(a.area, (N * A) ** 2 / 100, 1e-6)
  }
})

test('the height follows the surface when it drifts, and vibration of the layer is reported', async () => {
  const t = traj([frame([{ h: 3.2 }], box), frame([{ h: 3.2 }], box, [0, 0, 6], 0.2)], box)
  const a = await run(t, { track: [FIRST] })
  close(a.tracks[0].height[1], 3.2, 0.02)
  assert.ok(a.roughness > 0.08 && a.roughness < 0.2, String(a.roughness))
})

test('one face can be measured alone', async () => {
  const t = traj([frame([{ h: 3 }, { h: 4, side: -1 }], box)], box), free = LZ - 2.4
  for (const [sides, want] of [['top', [3, free - 4]], ['bottom', [free - 3, 4]]] as const) {
    const a = await run(t, { sides, track: [FIRST, FIRST + 3], cutoff: 5 })
    a.tracks.forEach((k, i) => close(k.height[0], want[i], 2e-3))
    assert.equal(adsorbed(a).mean, 1)
    assert.equal(a.sides, 1)
  }
})

test('the density integrates to the number of molecules', async () => {
  const ms: Mol[] = [3.1, 3.2, 3.3, 6, 7, 8, 9].map((h, i) => ({ h, side: i % 2 ? 1 : -1 }))
  const a = await run(traj([frame(ms, box), frame(ms, box, [0, 0, 3])], box))
  close(a.density[0].rho.reduce((s, r) => s + r, 0) * 0.01 * a.area * a.sides, ms.length, 1e-9)
})

test('tilt: angles from the outward normal on both faces, and random orientations give 1 everywhere', async () => {
  const peak = async (ms: Mol[], o = {}) => { const a = await run(traj([frame(ms, box)], box), { surface: { elements: ['Au'] }, cutoff: 5, ...o }), q = adsorbed(a).tilt!; return [((q.indexOf(Math.max(...q)) + 0.5) * a.tilt!.max) / a.tilt!.bins, a.tilt!.max] }
  assert.deepEqual(await peak([{ h: 3, tilt: 32 }, { h: 3, tilt: 32, side: -1, turn: 70 }]), [32.5, 90])
  // Atom 1 is the oxygen along +tilt. The direction matters here, so the range is 0…180°.
  assert.deepEqual(await peak([{ h: 3, tilt: 125 }, { h: 3, tilt: 125, side: -1 }], { axis: { from: [0], to: [1] } }), [125, 180])
  // Fibonacci sphere: even over all directions.
  const all: Mol[] = Array.from({ length: 4000 }, (_, i) => ({ h: 3, tilt: (Math.acos(1 - (2 * i + 1) / 4000) * 180) / Math.PI, turn: i * 137.50776 }))
  const fs = Array.from({ length: 1000 }, (_, f) => frame(all.slice(4 * f, 4 * f + 4), box))
  const q = adsorbed(await run(traj(fs, box), { surface: { elements: ['Au'] }, cutoff: 5 })).tilt!
  q.forEach((v, i) => close(v, 1, 0.12, `band ${i}`))
})

test('the automatic cutoff falls between the first layer and the gas, and is reported as automatic', async () => {
  let s = 1
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647)
  const layer = () => 3.2 + 0.2 * Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd())
  const fs = Array.from({ length: 400 }, () => frame([...[1, -1, 1, -1].map(side => ({ h: layer(), side: side as 1 | -1 })), { h: 5 + 7 * rnd() }], box))
  const a = await run(traj(fs, box)), q = adsorbed(a)
  assert.ok(q.auto && q.cutoff > 3.6 && q.cutoff < 4.6, String(q.cutoff))
  close(q.mean, 4, 0.1)
  assert.equal(adsorbed(a, 40).mean, 5)
})

test('averages can leave out the first frames', async () => {
  const t = traj([frame([{ h: 9 }], box), frame([{ h: 3 }], box), frame([{ h: 3 }], box)], box)
  const q = adsorbed(await run(t, { start: 1, cutoff: 5 }))
  assert.deepEqual([q.mean, [...q.count]], [1, [0, 1, 1]])
})

test('molecules bonded to a metal count as adsorbed, and the oxygen of an oxide as surface', async () => {
  const t = traj([frame([{ h: 2, tilt: 0 }, { h: 3.2 }], box)], box)
  assert.equal((await run(t)).molecules, 2)
  // Rock salt: the second element fills the sites between the metal atoms.
  const p: number[] = [], symbols: string[] = [], a = 2.1, w = 6 * a
  for (let k = 0; k < 3; k++) for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) { p.push(i * a, j * a, k * a); symbols.push((i + j + k) % 2 ? 'O' : 'Mg') }
  p.push(1, 1, 8, 1.96, 1, 8, 0.76, 1.93, 8); symbols.push('O', 'H', 'H')
  const s = await run({ n: symbols.length, symbols, frames: [Float32Array.from(p)], cells: [{ m: Float64Array.of(w, 0, 0, 0, w, 0, 0, 0, 25), pbc: [true, true, true] }], warnings: [] })
  assert.deepEqual([s.others, s.referenceAtoms, s.tilt!.what], [['H2O'], [36, 36], 'dipole'])
})

test('systems without a free surface are refused with a reason', async () => {
  const t = traj([frame([{ h: 3 }], box)], box)
  await assert.rejects(run({ ...t, cells: [null] }), /unit cell/)
  await assert.rejects(run({ ...t, symbols: t.symbols.map(s => (s === 'Au' ? 'He' : s)) }), /endless sheet/)
  await assert.rejects(run(t, { surface: { elements: ['Pt'] } }), /No atom fits/)
  await assert.rejects(run(t, { species: 'H2O' }), /There are CO2/)
  await assert.rejects(run(traj([frame([{ h: 1 }], [N * A, 0, 0, 0, N * A, 0, 0, 0, 5])], [N * A, 0, 0, 0, N * A, 0, 0, 0, 5]), { surface: { elements: ['Au'] } }), /fill the cell/)
})

/**
 * Gold in rows along y. Each entry of `rows` says how many layers that row has more than the lowest one, and `drop` lowers the next copy of the cell,
 * so that [0,0,0,0,0,-1,-1,-1,-1,-1] with drop 2 is an endless staircase. The lower face is the mirror image, or flat.
 */
const H = 2.4
type On = { row: number; h: number; side?: 1 | -1; tilt?: number }
function steps(rows: number[], drop: number, on: On[], shift = [0, 0, 0], lean = [0, 0], symbols = ['C', 'O', 'O']): Trajectory {
  const cell = [rows.length * A, 0, -drop * H, 0, N * A, 0, lean[0], lean[1], 45], p: number[] = [], kinds: string[] = [], add = (e: string, ...x: number[]) => { p.push(...x); kinds.push(e) }
  rows.forEach((r, i) => { for (let k = -2; k <= (drop ? 0 : r); k++) for (let j = 0; j < N; j++) add('Au', i * A, j * A, (drop ? r + k : k) * H) })
  on.forEach(({ row, h, side = 1, tilt = 90 }, k) => {
    const c = [row * A, (k % N) * A, side > 0 ? rows[row] * H + h : ((drop ? rows[row] : 0) - 2) * H - h], d = [0, 1.16 * Math.sin(rad(tilt)), side * 1.16 * Math.cos(rad(tilt))]
    symbols.forEach((e, q) => add(e, ...c.map((x, a) => x + [0, 1, -1][q] * d[a])))
  })
  const v = [cell.slice(0, 3), cell.slice(3, 6), cell.slice(6, 9)], n = kinds.length
  // Move all atoms, then shift each one by some cell vectors on its own.
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) p[3 * i + a] += shift[a] + v[0][a] * ((i % 3) - 1) + v[1][a] * (i % 2) - v[2][a] * (i % 2)
  return { n, symbols: kinds, frames: [Float32Array.from(p)], cells: [{ m: Float64Array.from(cell), pbc: [true, true, true] }], warnings: [] }
}
const TERRACE = [1, 1, 1, 1, 1, 0, 0, 0, 0, 0], STAIR = [0, 0, 0, 0, 0, -1, -1, -1, -1, -1]
const carbons = (t: Trajectory) => t.symbols.flatMap((s, i) => (s === 'C' ? [i] : []))

test('steps: molecules at the same distance from both terraces get the same height, in any cell', async () => {
  // Each sits right above an atom in the middle of a terrace, so the distance is known.
  const on: On[] = [{ row: 2, h: 3.2 }, { row: 7, h: 3.2 }, { row: 2, h: 3.4, side: -1 }]
  for (const [rows, drop] of [[TERRACE, 0], [STAIR, 2]] as const) for (const lean of [[0, 0], [5, -4]]) for (const z of [7.7, 31]) {
    const t = steps(rows, drop, on, [3, 1, z], lean), a = await run(t, { track: carbons(t), cutoff: 5 })
    assert.equal(a.method, 'nearest')
    a.tracks.forEach((k, i) => close(k.height[0], on[i].h, 1e-3, `drop ${drop} z ${z}`))
    assert.equal(adsorbed(a).mean, 3)
    assert.equal(adsorbed(await run(t, { sides: 'top', cutoff: 5 })).mean, 2)
  }
  // One plane is wrong by the height of the step. It is still there on request, with a warning.
  const t = steps(TERRACE, 0, on), a = await run(t, { track: carbons(t), cutoff: 5, height: 'plane' })
  close(a.tracks[1].height[0], 3.2 - H, 1e-3)
  assert.match(a.notes.join(), /not flat: \d+%/)
})

test('steps: the tilt is measured from the surface below the molecule', async () => {
  // The terraces of the staircase lean by 18° against the mean surface.
  const t = steps(STAIR, 2, [{ row: 2, h: 3.2, tilt: 32 }, { row: 7, h: 3.2, tilt: 32 }]), q = adsorbed(await run(t, { surface: { elements: ['Au'] }, cutoff: 5 })).tilt!
  assert.equal(q.filter(v => v > 0).length, 1)
  assert.ok(q[6] > 0)
})

test('steps: an even gas has the same density at every distance, because it is divided by the space that is there', async () => {
  let s = 1
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647)
  for (const [rows, drop, sides] of [[TERRACE, 0, 'both'], [STAIR, 2, 'top']] as const) {
    const t = steps(rows, drop, Array.from({ length: 300 }, () => ({ row: 0, h: 0 })), [0, 0, 0], [5, -4], ['He']), m = t.cells[0]!.m, gold = 3 * t.symbols.lastIndexOf('Au') + 3
    const fs = Array.from({ length: 401 }, (_, f) => {
      const p = t.frames[0].slice()
      // A lattice in the first frame, where atoms that overlap would count as bonded, and random places afterwards.
      for (let k = 0; k < 300; k++) { const x = f ? [rnd(), rnd(), rnd()] : [(k % 10) / 10, (Math.floor(k / 10) % 5) / 5, (Math.floor(k / 50) + 0.5) / 6]; for (let a = 0; a < 3; a++) p[gold + 3 * k + a] = x[0] * m[a] + x[1] * m[3 + a] + x[2] * m[6 + a] }
      return p
    })
    const a = await run({ ...t, frames: fs, cells: fs.map(() => t.cells[0]) }, { surface: { elements: ['Au'] }, start: 1, sides }), want = 300 / ((m[0] * m[4] * m[8] + m[2] * -m[4] * m[6]) / 1000)
    for (let z = 3; z < 12; z += 1) close(a.density[0].rho.slice(Math.round((z - a.low) * 10), Math.round((z + 1 - a.low) * 10)).reduce((x, y) => x + y, 0) / 10 / want, 1, 0.05, `${sides} ${z} Å`)
  }
})

test('the figure of an uneven surface names the distance it shows, and a plane that was asked for is marked in the panels', () => {
  const t = steps(TERRACE, 0, [{ row: 2, h: 3.2 }, { row: 7, h: 3.2 }]), make = (height: string) => buildFigure(t, normalizeSpec({ adsorption: { height, cutoff: 5 } }, t))
  const auto = make('auto'), plane = make('plane')
  assert.deepEqual(auto.notes, [])
  assert.ok(auto.svg.includes('Distance to surface (Å)') && !auto.svg.includes('Height (Å)') && !auto.svg.includes('not reliable'))
  assert.match(auto.caption, /nearest atom of the surface .*not flat: \d+% of its area/)
  assert.equal(plane.svg.split('Uneven surface: not reliable').length, 5)
  assert.match(plane.caption, /not reliable/)
  assert.match(plane.notes.join(), /not flat/)
  for (const f of [auto, plane]) assert.doesNotMatch(f.svg, /NaN|Infinity|undefined/)
})

const scene = () => traj([frame([{ h: 9 }, { h: 3.2 }], box), frame([{ h: 3.1, tilt: 80 }, { h: 3.2, side: -1 }], box), frame([{ h: 3.3 }, { h: 3.2 }], box)], box)

test('the figure draws all adsorption panels, finite, and says how the numbers were made', () => {
  const t = scene(), s = normalizeSpec({ time: { perFrame: 2, unit: 'ps' }, adsorption: { cutoff: 5.04, start: 1, track: [FIRST] } }, t), f = buildFigure(t, s)
  assert.deepEqual(s.figure.panels, ['structure', 'heights', 'coverage', 'profile', 'tilt'])
  assert.deepEqual(f.notes, [])
  assert.doesNotMatch(f.svg, /NaN|Infinity|undefined/)
  for (const w of ['Height (Å)', 'Adsorbed', 'Density (nm', 'Tilt of the long axis', 'C(50)']) assert.ok(f.svg.includes(w), w)
  assert.match(f.caption, /below 5\.0 Å .*chosen by hand.*2\.0 ± 0\.0 of 2 molecules.*frames from 2 ps/)
  assert.equal(buildFigure(t, normalizeSpec(JSON.parse(JSON.stringify(s)), t)).svg, f.svg)
})

test('a figure without a surface keeps its other panels and gives the reason', () => {
  const t = scene(), f = buildFigure({ ...t, cells: t.cells.map(() => null) }, normalizeSpec({ adsorption: {}, measurements: [{ atoms: [0, 1] }] }, t))
  assert.match(f.notes.join(), /unit cell/)
  assert.match(f.svg, /Frame/)
})

test('bad adsorption settings are refused', () => {
  const t = scene(), bad = (adsorption: object, why: RegExp) => assert.throws(() => normalizeSpec({ adsorption }, t), why)
  bad({ surface: { elements: ['Pt'] } }, /elements in this file/)
  bad({ surface: 'gold' }, /adsorption\.surface/)
  bad({ cutoff: -1 }, /cutoff/)
  bad({ start: 3 }, /start/)
  bad({ height: 'mean' }, /height/)
  bad({ track: [0, 1, 2, 3] }, /at most 3/)
  bad({ axis: { from: [0], to: [] } }, /empty/)
})

test('the bundled MD: CO2 lies flat in a layer near 3.3 Å on graphene, and its count stays level after the uptake', () => {
  const read = (f: string) => readFileSync(new URL(`../examples/${f}`, import.meta.url)), t = parseAny(read('co2-graphene.dtrj'))
  const s = normalizeSpec(JSON.parse(String(read('adsorption.json'))), t), a = adsorptionOf(t, s.adsorption), q = adsorbed(a), rho = a.density[0].rho
  assert.deepEqual([a.species, a.referenceAtoms, q.count[0]], ['CO2', [448, 448], 0])
  close(a.low + (rho.indexOf(Math.max(...rho)) + 0.5) * 0.1, 3.3, 0.21)
  assert.ok(q.tilt!.at(-1)! > 1.5 && q.tilt![6] < 1)
  const mean = (from: number, to: number) => q.count.subarray(from, to).reduce((x, y) => x + y, 0) / (to - from)
  close(mean(60, 180), mean(180, 301), 3)
})

test('the bundled MD on a stepped surface: distances replace heights, and the count agrees with the C–Cu contacts', () => {
  const read = (f: string) => readFileSync(new URL(`../examples/${f}`, import.meta.url)), t = parseAny(read('cu-co.dtrj'))
  const s = normalizeSpec(JSON.parse(String(read('cu-co.json'))), t), a = adsorptionOf(t, s.adsorption), q = adsorbed(a)
  assert.deepEqual([t.n, t.frames.length, a.species, a.method, q.count[0], q.count[500]], [472, 501, 'CO', 'nearest', 0, 13])
  const [lx, , , , ly] = t.cells[0]!.m, near = (d: number, l: number) => d - l * Math.round(d / l)
  // A carbon closer than 2.4 Å to a copper atom is bonded to it. No surface, layer or centre of mass is involved.
  const contacts = (f: Float32Array) => t.symbols.filter((e, c) => e === 'C' && t.symbols.some((m, i) => m === 'Cu'
    && Math.hypot(near(f[3 * c] - f[3 * i], lx), near(f[3 * c + 1] - f[3 * i + 1], ly), f[3 * c + 2] - f[3 * i + 2]) < 2.4)).length
  for (const k of [0, 50, 125, 250, 375, 500]) assert.equal(q.count[k], contacts(t.frames[k]), `frame ${k}`)
})
