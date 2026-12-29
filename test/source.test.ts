import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { frames, fromTrajectory, parseAny, series, seriesFrom, toTrajectory } from '../src/index.ts'

const t = parseAny(new Uint8Array(readFileSync(new URL('../examples/ala2-water.dtrj', import.meta.url))))
const s = fromTrajectory(t)

test('a source gives the same frames and measurements as the trajectory it wraps', async () => {
  assert.equal(s.length, t.frames.length)
  const f = await s.read(3)
  assert.deepEqual([f.index, f.pos, f.cell], [3, t.frames[3], t.cells[3]])
  const ms = [{ label: 'φ', atoms: [4, 6, 8, 14] }, { label: 'd', atoms: [4, 200] }]
  assert.deepEqual(await seriesFrom(s, ms), ms.map(m => series(t, m)))
})

test('a range walks over the chosen frames only', async () => {
  const seen: number[] = []
  for await (const f of frames(s, { start: 1, stop: 9, step: 3 })) seen.push(f.index)
  assert.deepEqual(seen, [1, 4, 7])
  assert.deepEqual((await toTrajectory(s, { stop: 2 })).frames, t.frames.slice(0, 2))
  const [d] = await seriesFrom(s, [{ label: 'd', atoms: [4, 6] }], { start: 5, step: 2 })
  assert.equal(d[1], series(t, { label: 'd', atoms: [4, 6] })[7])
})

test('bad requests are refused', async () => {
  await assert.rejects(s.read(t.frames.length), /does not exist/)
  await assert.rejects(s.read(-1), /does not exist/)
  await assert.rejects(toTrajectory(s, {}, 1000), /GB of memory/)
  await assert.rejects(toTrajectory(s, { step: 0 }), /step ≥ 1/)
  await assert.rejects(seriesFrom(s, [{ label: '', atoms: [0, t.n] }]), /out of range/)
})
