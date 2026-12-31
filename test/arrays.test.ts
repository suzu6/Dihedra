import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fromArrays, normalizeSpec, toTrajectory } from '../src/index.ts'

const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8')

test('arrays become a source, with one cell or one for each frame', async () => {
  const positions = Float64Array.from({ length: 12 }, (_, i) => i), a = [5, 0, 0, 0, 5, 0, 0, 0, 5], b = a.map(v => v * 2)
  const one = fromArrays({ numbers: [8, 1], positions, cell: a, pbc: [true, true, false], time: [0, 0.5] })
  assert.deepEqual([one.n, one.length, one.symbols], [2, 2, ['O', 'H']])
  assert.deepEqual(await one.read(1), { index: 1, pos: Float32Array.of(6, 7, 8, 9, 10, 11), cell: { m: Float64Array.from(a), pbc: [true, true, false] }, time: 0.5 })
  const two = await toTrajectory(fromArrays({ symbols: ['O', 'H'], positions, cell: [...a, ...b] }))
  assert.deepEqual(two.cells.map(c => c!.m[0]), [5, 10])
  assert.equal((await fromArrays({ symbols: ['O', 'H'], positions }).read(0)).cell, null)
})
test('arrays that do not fit together are refused', async () => {
  const symbols = ['O', 'H']
  assert.throws(() => fromArrays({ positions: [0, 0, 0] }), /symbols or numbers/)
  assert.throws(() => fromArrays({ symbols, positions: [0, 0, 0] }), /multiple of 3 × 2/)
  assert.throws(() => fromArrays({ symbols, positions: new Float32Array(18), cell: new Float32Array(18) }), /9 for each of the 3 frames/)
  assert.throws(() => fromArrays({ symbols, positions: new Float32Array(6), names: ['O'] }), /names/)
  await assert.rejects(fromArrays({ symbols, positions: [0, 0, 0, 0, NaN, 0] }).read(0), /Frame 0 has no position for atom 1/)
})
test('a view can have any background colour, and nothing else', async () => {
  const t = await toTrajectory(fromArrays({ symbols: ['O'], positions: [0, 0, 0] })), of = (background: string) => normalizeSpec({ view: { background } }, t).view.background
  assert.equal(of('#f4F5f6'), '#f4F5f6')
  for (const bad of ['red', '#fff', '#12345g', '"/>']) assert.throws(() => of(bad), /view\.background/)
})
test('the React component in the README is the one that is tested', () => {
  assert.ok(read('../README.md').includes('```tsx\n' + read('package/app/src/Molecule.tsx') + '```\n'))
})
