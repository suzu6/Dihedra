import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildFigure, formatValue, labelText, normalizeSpec, placeLabels, parseAny, rdf, series } from '../src/index.ts'

const load = (f: string) => parseAny(readFileSync(new URL(`../examples/${f}`, import.meta.url)))
const ala = load('ala2.dtrj')
const phi = { label: 'φ', atoms: [4, 6, 8, 14] }, psi = { label: 'ψ', atoms: [6, 8, 14, 16] }

test('the same spec gives the same figure, and every number in it is finite', () => {
  const spec = normalizeSpec({ measurements: [phi, psi, { label: 'd', atoms: [5, 17] }] }, ala)
  const a = buildFigure(ala, spec)
  assert.equal(a.svg, buildFigure(ala, normalizeSpec(JSON.parse(JSON.stringify(spec)), ala)).svg)
  assert.doesNotMatch(a.svg, /NaN|Infinity|undefined/)
  assert.deepEqual(a.notes, [])
  assert.match(a.svg, /width="178mm"/)
})

test('labels from a file cannot add markup', () => {
  const f = buildFigure(ala, normalizeSpec({ measurements: [{ ...phi, label: '<script>x</script>' }], time: { perFrame: 1, unit: '"><b>' } }, ala))
  assert.doesNotMatch(f.svg, /<script|<b>/)
})

test('a panel that cannot be drawn is reported, not faked', () => {
  const f = buildFigure(ala, normalizeSpec({ measurements: [phi], figure: { panels: ['fes', 'rdf', 'timeseries'] } }, ala))
  assert.equal(f.notes.length, 2)
})

test('bad specs are refused', () => {
  const bad = (s: object, why: RegExp) => assert.throws(() => normalizeSpec(s, ala), why)
  bad({ measurements: [{ atoms: [0, 99] }] }, /below 22/)
  bad({ measurements: [{ atoms: [0, 0] }] }, /twice/)
  bad({ measurements: [{ atoms: [0] }] }, /2, 3 or 4/)
  bad({ frame: 1e9 }, /frame/)
  bad({ figure: { temperature: 0 } }, /temperature/)
})

test('water O–O g(r) of the bundled MD has its first peak near 2.8 Å and tends to 1', () => {
  const r = rdf(load('ala2-water.dtrj'), 'O', 'O', { maxFrames: 20 })
  const peak = r.g.indexOf(Math.max(...r.g))
  assert.ok(Math.abs(r.r[peak] - 2.8) < 0.1, `peak at ${r.r[peak]}`)
  const tail = r.g.slice(-20).reduce((a, b) => a + b, 0) / 20
  assert.ok(Math.abs(tail - 1) < 0.05, `tail ${tail}`)
})

/** The texts of the structure panel that belong to measurements. */
const inStructure = (svg: string) => [...svg.matchAll(/<text[^>]*paint-order="stroke">([^<]*)</g)].map(m => m[1])
const only = (view: object, more: object = {}) => normalizeSpec({ measurements: [phi, psi], view, figure: { panels: ['structure'] }, ...more }, ala)

test('labels show the name and the value, with a real minus sign, and only the name if the value is undefined', () => {
  assert.equal(labelText(phi, -99.68, true), 'φ −99.7°')
  assert.equal(labelText({ label: 'd', atoms: [0, 1] }, 3.4159, true), 'd 3.42 Å')
  assert.equal(labelText(phi, NaN, true), 'φ')
  assert.equal(labelText(phi, -99.68, false), 'φ')
  assert.equal(formatValue(-0.01, 'dihedral'), '0.0°')
})

test('the structure panel shows the values of its frame, and the caption names the frame', () => {
  for (const frame of [0, 153]) {
    const f = buildFigure(ala, only({}, { frame, time: { perFrame: 2, unit: 'ps' } }))
    assert.deepEqual(inStructure(f.svg), [phi, psi].map(m => labelText(m, series(ala, m)[frame], true)))
    assert.ok(f.caption.includes(`frame ${frame} at ${2 * frame} ps`), f.caption)
  }
})

test('view.values turns the numbers off, and must be true or false', () => {
  assert.deepEqual(inStructure(buildFigure(ala, only({ values: false })).svg), ['φ', 'ψ'])
  assert.throws(() => only({ values: 'no' }), /view.values/)
})

test('labels stay inside the panel and apart, for φ and ψ of the example and for random places', () => {
  const b = { x: 10, y: 20, w: 200, h: 120 }
  const check = (ls: { at: [number, number]; text: string }[]) => {
    const q = placeLabels(ls, b, 8).map(l => l!.box)
    assert.deepEqual(placeLabels(ls, b, 8).map(l => l!.box), q)
    q.forEach((c, i) => {
      assert.ok(c.x >= b.x - 1e-6 && c.x + c.w <= b.x + b.w + 1e-6 && c.y >= b.y - 1e-6 && c.y + c.h <= b.y + b.h + 1e-6)
      for (const d of q.slice(0, i)) assert.ok(c.x + c.w <= d.x + 1e-6 || d.x + d.w <= c.x + 1e-6 || c.y + c.h <= d.y + 1e-6 || d.y + d.h <= c.y + 1e-6)
    })
  }
  let s = 1
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647)
  for (let n = 0; n < 2000; n++) check([0, 1, 2, 3].map(i => ({ at: [b.x + rnd() * b.w, b.y + rnd() * b.h * (n % 2 ? 1 : 0.1)], text: ['φ −99.7°', 'ψ 146.1°', 'd 3.42 Å', 'a long name 120.0°'][i] })))
  // The bundled example, from many sides: read the places back from the figure.
  for (let k = 0; k < 24; k++) {
    const [c, z] = [Math.cos(k / 4), Math.sin(k / 4)]
    const svg = buildFigure(ala, only({ rotation: [c, 0, z, 0, 1, 0, -z, 0, c] }, { frame: 60 * k })).svg
    const q = [...svg.matchAll(/<text x="([^"]+)" y="([^"]+)" text-anchor="middle" font-size="([^"]+)" [^>]*paint-order/g)].map(m => m.slice(1).map(Number))
    assert.equal(q.length, 2)
    assert.ok(Math.abs(q[0][1] - q[1][1]) >= q[0][2] || Math.abs(q[0][0] - q[1][0]) >= q[0][2] * 4, JSON.stringify(q))
  }
})

test('axis titles stay inside the figure, also beside long tick labels', () => {
  for (const width of [85, 178]) {
    const f = buildFigure(ala, normalizeSpec({ measurements: [phi, { label: 'd', atoms: [5, 17] }], figure: { width } }, ala))
    const xs = [...f.svg.matchAll(/rotate\(-90 ([\d.-]+)/g)].map(m => +m[1])
    assert.ok(xs.length > 4 && Math.min(...xs) >= 7 * 0.95, String(xs))
    assert.doesNotMatch(f.svg, /⁻/)
  }
})

test('van der Waals balls hide the bonds of the structure panel, and bondScale 0 leaves them out', () => {
  const draw = (view: object) => buildFigure(ala, normalizeSpec({ view, figure: { panels: ['structure'] } }, ala)).svg
  const r = (svg: string) => Math.max(...[...svg.matchAll(/<circle [^>]* r="([\d.]+)" fill="url/g)].map(m => +m[1])), lines = (svg: string) => svg.match(/<line /g)?.length ?? 0
  const [small, vdw, bare] = [draw({}), draw({ spheres: 'vdw' }), draw({ bondScale: 0 })]
  // Carbon: 1.7 Å against 0.14 + 0.32 × 0.76 Å.
  assert.ok(Math.abs(r(vdw) / r(small) - 1.7 / 0.3832) < 0.05, `${r(vdw)} ${r(small)}`)
  assert.ok(lines(small) > 60); assert.equal(lines(vdw), 0); assert.equal(lines(bare), 0); assert.equal(r(bare), r(small))
  assert.throws(() => draw({ spheres: 'big' }), /view.spheres/)
})

test('an outline stands out from what is far behind, is thinner before what is close, and draws the same light as the 3D view', () => {
  const at = (z: number, x: number) => `Ar ${x} 0 ${z}\n`, t = parseAny(new TextEncoder().encode(`3\n\n${at(0, 0)}${at(-0.8, 0.3)}${at(-6, 0.6)}`))
  const draw = (style?: string) => buildFigure(t, normalizeSpec({ view: { extent: 5, ...(style ? { style } : {}) }, figure: { panels: ['structure'] } }, t)).svg
  const svg = draw(), all = [...svg.matchAll(/<circle cx="([\d.]+)" cy="[\d.]+" r="([\d.]+)" fill="(url|#)/g)].map(m => ({ x: +m[1], r: +m[2], ball: m[3] === 'url' }))
  const xs = [...new Set(all.map(c => c.x))].sort((a, b) => a - b), order = all.map(c => 'front close far'.split(' ')[xs.indexOf(c.x)] + (c.ball ? '' : all.some(o => o.x === c.x && !o.ball && o.r > c.r) ? ' thin' : ' full'))
  const place = (what: string) => order.indexOf(what)
  assert.ok(place('far') < place('front full') && place('front full') < place('close') && place('close') < place('front thin') && place('front thin') < place('front'), order.join())
  assert.equal(svg, draw('flat')); assert.notEqual(svg, draw('soft'))
})
