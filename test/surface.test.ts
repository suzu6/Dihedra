import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findBonds, metalMask, waterMask, without } from '../src/core/bonds.ts'
import { makeCell } from '../src/core/cell.ts'
import { rdf, rdfFrom } from '../src/core/rdf.ts'
import { Scene } from '../src/figure/scene.ts'
import { fromTrajectory } from '../src/core/source.ts'
import { waterBox } from '../src/app/bench.ts'
import type { Trajectory } from '../src/core/types.ts'

/** A 3 × 3 × 2 square Pt slab with CO standing on the first atom of its upper layer, and an Fe centre with four N far above it. */
function slab(): Trajectory {
  const p: number[] = [], symbols: string[] = [], add = (s: string, ...q: number[]) => { symbols.push(s); p.push(...q) }
  for (let k = 0; k < 2; k++) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) add('Pt', 2.8 * i, 2.8 * j, 2.8 * k)
  add('C', 0, 0, 4.65); add('O', 0, 0, 5.8)
  add('Fe', 4, 4, 15)
  for (const [x, y] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) add('N', 4 + x, 4 + y, 15)
  return { n: symbols.length, symbols, frames: [Float32Array.from(p)], cells: [makeCell([30, 0, 0, 0, 30, 0, 0, 0, 30])], warnings: [] }
}

test('a slab is told from a metal centre, and keeps only its bonds to other atoms', () => {
  const t = slab(), all = findBonds(t.frames[0], t.symbols, t.cells[0]), mask = metalMask(all, t.symbols)
  assert.deepEqual([...mask].flatMap((m, i) => (m ? [i] : [])), Array.from({ length: 18 }, (_, i) => i))
  const left = without(all, mask), pairs = Array.from({ length: left.length / 2 }, (_, k) => `${t.symbols[left[2 * k]]}-${t.symbols[left[2 * k + 1]]}`).sort()
  assert.deepEqual(pairs, ['C-O', 'Fe-N', 'Fe-N', 'Fe-N', 'Fe-N', 'Pt-C'])
  const s = new Scene(t), v = { solvent: 'show', atomScale: 1 } as never
  assert.equal(s.bonds(0).length, 12)
  assert.ok(s.radius(0, v) > 1.3 && s.radius(20, v) < 0.7, 'slab atoms touch, the Fe centre stays a small ball')
})

test('water is recognised, and hydronium, hydroxide and shared hydrogens are not', () => {
  const symbols = ['O', 'H', 'H', 'O', 'H', 'H', 'H', 'O', 'H', 'O', 'H', 'H', 'O']
  const bonds = Uint32Array.of(0, 1, 0, 2, 3, 4, 3, 5, 3, 6, 7, 8, 9, 10, 9, 11, 11, 12)
  assert.deepEqual([...waterMask(bonds, symbols)], [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
})

test('g(r) from a source equals g(r) from memory', async () => {
  const t = waterBox(5, 4), it = rdfFrom(fromTrajectory(t), 'O', 'H', { bins: 40 })
  for (;;) { const r = await it.next(); if (r.done) { assert.deepEqual(r.value, rdf(t, 'O', 'H', { bins: 40 })); break } }
})
