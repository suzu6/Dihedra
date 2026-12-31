import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { average, blockError, buildFigure, fromTrajectory, normalizeSpec, packTrajectory, parseAny, parseXyz, planProperties, propertiesFrom, propertiesOf, rdf, summary, unpackTrajectory, type PropertyId, type Trajectory } from '../src/index.ts'

const load = (f: string) => parseAny(new Uint8Array(readFileSync(new URL(`../examples/${f}`, import.meta.url))))
const near = (a: number, b: number, tol: number) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`)
let seed = 1
const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647), gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd())
/** Values with standard deviation 1 that forget their past over `tau` steps. The error of their mean is known. */
function noise(N: number, tau: number): { v: Float64Array; error: number } {
  const a = Math.exp(-1 / tau), v = new Float64Array(N)
  for (let i = 0, y = gauss(); i < N; i++, y = a * y + Math.sqrt(1 - a * a) * gauss()) v[i] = y
  return { v, error: Math.sqrt((1 + a) / (1 - a) / N) }
}

test('the block error agrees with series whose error is known, where the plain one is far too small', () => {
  for (const [N, tau] of [[1500, 0.01], [1500, 2], [3000, 10]]) {
    let sum = 0, plain = 0, inside = 0, drifts = 0
    for (let r = 0; r < 200; r++) { const { v, error } = noise(N, tau), q = average(v, 'scalar'); assert.ok(q.error, `${N} ${tau}`); sum += q.error / error / 200; plain += q.sd / Math.sqrt(N) / error / 200; inside += +(Math.abs(q.mean) < 2 * q.error); drifts += +(q.drifts || q.start !== null) }
    assert.ok(sum > 0.85 && sum < 1.1, `${tau}: ${sum}`); assert.ok(inside > 176, `${tau}: ${inside}`); assert.ok(drifts < 16, `${tau}: ${drifts}`)
    if (tau === 10) assert.ok(plain < 0.3)
  }
})

test('there is no error when too few values are independent, and drift is reported where it is', () => {
  let none = 0, seen = 0
  for (let r = 0; r < 100; r++) { none += +(average(noise(300, 40).v, 'scalar').error === null); seen += +average(noise(1500, 2).v.map((x, i) => x + i / 1000), 'scalar').drifts }
  assert.ok(none > 95, String(none)); assert.ok(seen > 95, String(seen))
  assert.equal(average(new Float64Array(50).fill(0.1 + 0.2), 'scalar').error, 0)
  assert.equal(blockError([1]), null)
})

test('dihedrals around 180° keep a small error, and broad ones have none', () => {
  const v = noise(1500, 2).v, q = average(v.map(x => { const a = 180 + 5 * x; return a > 180 ? a - 360 : a }), 'dihedral')
  near(q.error!, 5 * average(v, 'scalar').error!, 0.02); near(Math.abs(q.mean), 180, 1)
  assert.equal(average(v.map(x => ((((x * 200) % 360) + 540) % 360) - 180), 'dihedral').why, 'broad')
})

const CELL = (L: number) => ({ m: Float64Array.from([L, 0, 0, 0, L, 0, 0, 0, L]), pbc: [true, true, true] as [boolean, boolean, boolean] })
/** A bent chain of 6 carbons in a cell, turned, shifted and wrapped into the cell atom by atom. */
function chain(turn: number, shift: number[], bend = 0): Float32Array {
  const [c, s] = [Math.cos(turn), Math.sin(turn)], L = 12
  return Float32Array.from([0, 1, 2, 3, 4, 5].flatMap(i => { const x = i * 1.25, y = (i % 2) * 0.8, z = i === 5 ? bend : 0; return [c * x - s * y, s * x + c * y, z].map((v, k) => { const w = v + shift[k]; return w - L * Math.floor(w / L) }) }))
}
const traj = (frames: Float32Array[], symbols: string[], cells: Trajectory['cells']): Trajectory => ({ n: symbols.length, symbols, frames, cells, warnings: [] })

test('RMSD does not see shifts, turns or the cell boundary, and sees a change of shape', () => {
  const t = traj([chain(0, [3, 6, 6]), chain(1.1, [11, 11.8, 0.1]), chain(-2.5, [0.2, 0.3, 11.9]), chain(0.7, [11, 3, 11.9], 0.9)], Array(6).fill('C'), Array(4).fill(CELL(12)))
  const [v] = propertiesOf(t, ['rmsd'])
  for (const x of v.slice(0, 3)) near(x, 0, 1e-3)
  assert.ok(v[3] > 0.15 && v[3] < 0.9 / Math.sqrt(6), String(v[3]))
  // A mirror image is another shape.
  const m = chain(0, [3, 6, 6], 0.9), mirror = m.map((x, i) => (i % 3 === 2 ? (12 - x) % 12 : x))
  assert.ok(propertiesOf(traj([m, mirror], t.symbols, [CELL(12), CELL(12)]), ['rmsd'])[0][1] > 0.1)
})

test('a solid is followed through the boundary without turning it, and drift of the whole does not count', () => {
  const a = 3.6, L = 4 * a, sites = [0, 1, 2, 3].flatMap(i => [0, 1, 2, 3].flatMap(j => [0, 1, 2, 3].flatMap(k => [[0, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]].map(b => [(i + b[0]) * a, (j + b[1]) * a, (k + b[2]) * a])))).flat()
  const put = (d: number, u: number) => Float32Array.from(sites, (x, i) => { const w = x + d + (Math.floor(i / 3) % 2 ? u : -u); return w - L * Math.floor(w / L) })
  const t = traj([put(0, 0), put(5, 0), put(-2, 0.2)], Array(256).fill('Cu'), Array(3).fill(CELL(L))), p = planProperties(t, { pos: t.frames[0], cell: t.cells[0] })
  assert.ok(p.body!.endless); assert.deepEqual(p.usual, ['volume', 'rmsd'])
  const [v] = propertiesOf(t, ['rmsd'])
  near(v[1], 0, 1e-4); near(v[2], 0.2 * Math.sqrt(3), 1e-4)
})

test('density, volume and numbers of the file, also through the packed format', async () => {
  const w = (L: number, more: string) => `3\nLattice="${L} 0 0 0 ${L} 0 0 0 ${L}" note="energy=7 x" ${more} Properties=species:S:1:pos:R:3\nO 0 0 0\nH 0.96 0 0\nH -0.24 0.93 0\n`
  const t = parseXyz(w(10, 'energy=-1.5e2 stress="1 2 3" step=4 ok=T') + w(5, 'energy=-151'))
  assert.deepEqual(t.values, [{ energy: -150, step: 4 }, { energy: -151 }])
  const ids: PropertyId[] = ['density', 'volume', 'file:energy', 'file:step'], v = propertiesOf(t, ids)
  near(v[0][0], 18.015 / 602.214, 1e-5); near(v[0][1] / v[0][0], 8, 1e-9); assert.deepEqual([...v[1]], [1, 0.125]); assert.deepEqual([...v[2]], [-150, -151]); assert.deepEqual([...v[3]], [4, NaN])
  assert.deepEqual(await propertiesFrom(fromTrajectory(unpackTrajectory(packTrajectory(t))), ids), v)
  assert.throws(() => propertiesOf(t, ['rmsd']), /no single large molecule/)
  assert.deepEqual(parseXyz('1\n i =        0, time =        0.500, E =       -17.16\nHe 0 0 0\n').values, [{ i: 0, time: 0.5, E: -17.16 }])
})

test('the bundled box: the start is too thin, and its density settles near that of water', () => {
  const t = load('box.dtrj'), [d] = propertiesOf(t, ['density'])
  assert.ok(d[0] < 0.8); assert.ok(average(d, 'scalar').start!.by < -0.05)
  const q = average(d.subarray(100), 'scalar')
  assert.equal(q.start, null); assert.equal(q.drifts, false); near(q.mean, 1, 0.02); assert.ok(q.error! > 0.0005 && q.error! < 0.005, String(q.error))
})

test('the figure averages the chosen frames everywhere, shades them, and says so', () => {
  const t = load('box.dtrj'), F = t.frames.length, d = { label: 'd', atoms: [5, 17] }
  const spec = normalizeSpec({ time: { perFrame: 0.5, unit: 'ps' }, average: { start: 100 }, measurements: [d], properties: ['density', 'file:energy'], figure: { panels: ['timeseries', 'distribution', 'properties', 'rdf'], rdf: { pair: ['O', 'O'], rmax: 4 } } }, t), f = buildFigure(t, spec)
  assert.equal(f.svg.match(/class="band"/g)?.length, 3); assert.doesNotMatch(f.svg, /NaN|Infinity|undefined/)
  assert.ok(f.caption.includes(`Means are over the ${F - 100} frames from 50 ps to ${(F - 1) / 2} ps (grey).`), f.caption)
  const [v] = propertiesOf(t, ['density'])
  assert.match(f.caption, new RegExp(`Density: mean ${summary(v.subarray(100), 'scalar').mean.toFixed(3)}\\d* ± `))
  assert.match(f.caption, /averaged over 101 frames|averaged over \d+ frames/)
  assert.deepEqual(normalizeSpec(JSON.parse(JSON.stringify(spec)), t), spec)
  assert.doesNotMatch(buildFigure(t, normalizeSpec({ measurements: [d] }, t)).svg, /class="band"/)
  // Titles stay inside the figure beside numbers with many digits.
  assert.ok(Math.min(...[...f.svg.matchAll(/rotate\(-90 ([\d.-]+)/g)].map(m => +m[1])) >= 7 * 0.9)
  const cut = { ...t, frames: t.frames.slice(0, 20), cells: t.cells.slice(0, 20) }
  assert.deepEqual(rdf(t, 'O', 'O', { rmax: 4, start: 0, stop: 20 }).g, rdf(cut, 'O', 'O', { rmax: 4 }).g)
})

test('a drift inside the averaged frames is reported, and what cannot be drawn too', () => {
  const xyz = Array.from({ length: 400 }, (_, i) => `1\nenergy=${(i * 0.02 + gauss()).toFixed(5)} flat=3\nHe 0 0 0\n`).join(''), t = parseXyz(xyz)
  const f = buildFigure(t, normalizeSpec({ properties: ['file:energy', 'file:flat'], figure: { panels: ['properties'] } }, t))
  assert.match(f.notes.join(), /^energy still drifts within the averaged frames: by \+[78]\.\d+ ± /); assert.match(f.caption, /flat: 3 in every frame\./)
  const g = buildFigure(t, normalizeSpec({ properties: ['density'], figure: { panels: ['properties', 'structure'] } }, t))
  assert.match(g.notes.join(), /No density: the file has no cell/)
})

test('bad intervals and properties are refused', () => {
  const t = load('box.dtrj'), bad = (s: object, why: RegExp) => assert.throws(() => normalizeSpec(s, t), why)
  bad({ average: { start: 5, stop: 5 } }, /average\.stop/); bad({ average: { start: -1 } }, /average\.start/); bad({ average: { start: 1.5 } }, /whole/); bad({ average: { stop: 1e6 } }, /average\.stop/)
  bad({ average: { start: 5 }, adsorption: { start: 2 } }, /leave out adsorption\.start/)
  bad({ properties: ['entropy'] }, /properties/)
  assert.equal(normalizeSpec({ average: { start: 0 } }, t).average, undefined)
  assert.deepEqual(normalizeSpec({ adsorption: { start: 7 } }, t).average, { start: 7, stop: t.frames.length })
})
