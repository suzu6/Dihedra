import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { findBonds } from '../src/core/bonds.ts'
import { makeCell, minImage } from '../src/core/cell.ts'
import { covalentRadius } from '../src/core/elements.ts'
import { kernels, useKernels } from '../src/core/kernels.ts'
import { decodeXtc, indexXtc } from '../src/read/xtc.ts'
import { fromBytes } from '../src/index.ts'
import type { Cell } from '../src/core/types.ts'

let seed = 3
const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647)
after(() => useKernels(true))
/** Runs f with the compiled kernels and with their TypeScript twins. */
const both = <T>(f: () => T): [T, T] => { useKernels(true); assert.ok(kernels(), 'WebAssembly runs here'); const a = f(); useKernels(false); assert.equal(kernels(), null); return [a, f()] }
const pairs = (b: Uint32Array) => Array.from({ length: b.length / 2 }, (_, k) => `${b[2 * k]}-${b[2 * k + 1]}`).sort()

function brute(p: Float32Array, symbols: string[], cell: Cell | null): string[] {
  const mi = minImage(cell), out: string[] = []
  for (let i = 0; i < symbols.length; i++) for (let j = i + 1; j < symbols.length; j++) {
    const d = [0, 1, 2].map(k => p[3 * j + k] - p[3 * i + k])
    mi(d)
    const r = Math.hypot(...d)
    if (r > 0.4 && r < covalentRadius(symbols[i]) + covalentRadius(symbols[j]) + 0.4) out.push(`${i}-${j}`)
  }
  return out.sort()
}

test('bonds equal brute force, with and without WebAssembly', () => {
  const box = [20, 0, 0, 0, 22, 0, 0, 0, 24], skew = [20, 0, 0, 9, 20, 0, -8, 7, 21], tiny = [7, 0, 0, 0, 30, 0, 0, 0, 30]
  const cells: [string, Cell | null][] = [
    ['orthogonal', makeCell(box)], ['skewed', makeCell(skew)], ['slab, open along z', makeCell(box, [true, true, false])],
    ['wire', makeCell(skew, [false, false, true])], ['narrower than three bonds', makeCell(tiny)], ['no cell', null],
  ]
  for (const [name, cell] of cells) {
    const n = 500, symbols = Array.from({ length: n }, (_, i) => ['Pt', 'O', 'H', 'H', 'C'][i % 5])
    // From −1 to 2 cells, because a trajectory need not be wrapped.
    const p = Float32Array.from({ length: 3 * n }, () => (rnd() * 3 - 1) * 20)
    const [a, b] = both(() => findBonds(p, symbols, cell))
    assert.deepEqual(a, b, name)
    assert.ok(a.length > 20, name)
    assert.deepEqual(pairs(a), brute(p, symbols, cell), name)
  }
})

test('a dense system needs more room than expected', () => {
  const n = 900, p = Float32Array.from({ length: 3 * n }, () => rnd() * 12), symbols = Array<string>(n).fill('Pt')
  const [a, b] = both(() => findBonds(p, symbols, null))
  assert.ok(a.length / 2 > 4 * n)
  assert.deepEqual(a, b)
})

test('a coordinate that is not a number gives no bonds and no crash', () => {
  const p = Float32Array.from({ length: 300 }, () => rnd() * 12)
  p[4] = NaN; p[31] = Infinity
  const [a, b] = both(() => findBonds(p, Array<string>(100).fill('O'), makeCell([12, 0, 0, 0, 12, 0, 0, 0, 12])))
  assert.deepEqual(a, b)
  assert.ok(!a.includes(1) && !a.includes(10))
})

test('XTC decodes to the same bits with and without WebAssembly', async () => {
  for (const f of ['water.xtc', 'wide.xtc', 'huge.xtc', 'tiny.xtc']) {
    const src = fromBytes(new Uint8Array(readFileSync(new URL(`data/${f}`, import.meta.url)))), x = await indexXtc(src)
    for (let i = 0; i + 1 < x.start.length; i++) { const b = await src.read(x.start[i], x.start[i + 1]), [a, c] = both(() => decodeXtc(b, i)); assert.deepEqual(a, c) }
  }
})

test('damaged XTC data is refused by both', async () => {
  const b = new Uint8Array(readFileSync(new URL('data/water.xtc', import.meta.url))), x = await indexXtc(fromBytes(b)), one = b.slice(0, x.start[1])
  let refused = 0
  for (let k = 0; k < 200; k++) {
    const c = one.slice()
    for (let q = 0; q < 6; q++) c[92 + Math.floor(rnd() * (c.length - 92))] = rnd() * 256
    const [p, q] = both(() => { try { return decodeXtc(c, 0).pos } catch (e) { return (e as Error).message } })
    if (typeof p === 'string') refused++
    assert.equal(typeof p, typeof q)
  }
  assert.ok(refused > 0)
})
