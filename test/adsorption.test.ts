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
