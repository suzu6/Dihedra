import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildFigure, normalizeSpec, parseAny, rdf } from '../src/index.ts'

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
