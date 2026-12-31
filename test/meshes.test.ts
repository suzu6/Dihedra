import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isosurface, meshes, readCube, tube, type Grid, type Surface } from '../src/viewer/meshes.ts'

/** Samples a function of the place in Å. */
const sample = (size: Grid['size'], steps: number[], origin: number[], f: (x: number, y: number, z: number) => number): Grid => {
  const values = new Float32Array(size[0] * size[1] * size[2])
  for (let i = 0, o = 0; i < size[0]; i++) for (let j = 0; j < size[1]; j++) for (let k = 0; k < size[2]; k++, o++) {
    const [x, y, z] = [0, 1, 2].map(a => origin[a] + i * steps[a] + j * steps[3 + a] + k * steps[6 + a])
    values[o] = f(x, y, z)
  }
  return { origin, steps, size, values }
}
const at = (s: Surface, i: number) => [...s.positions.subarray(3 * i, 3 * i + 3)]
/** Volume inside, which is negative when the triangles are inside out, and the area. */
const measure = (s: Surface) => {
  let volume = 0, area = 0
  for (let i = 0; i < s.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map(k => at(s, s.indices[i + k])), u = b.map((v, k) => v - a[k]), v = c.map((x, k) => x - a[k])
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    volume += (n[0] * a[0] + n[1] * a[1] + n[2] * a[2]) / 6; area += Math.hypot(...n) / 2
  }
  return { volume, area }
}
/** In a surface without holes, every edge is walked as often in one direction as in the other. */
const holes = (s: Surface) => {
  const edges = new Map<string, number>()
  for (let i = 0; i < s.indices.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = s.indices[i + k], b = s.indices[i + ((k + 1) % 3)], key = a < b ? `${a},${b}` : `${b},${a}`
    edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1))
  }
  return [...edges.values()].filter(n => n).length
}
const near = (a: number, b: number, part: number) => assert.ok(Math.abs(a / b - 1) < part, `${a} is not ${b}`)
const ball = (x: number, y: number, z: number) => 2 - Math.hypot(x - 0.1, y + 0.2, z - 0.3)

test('the surface of a ball has its size, its place and its normals, on straight, skewed and mirrored grids', () => {
  for (const [name, steps] of [['straight', [0.1, 0, 0, 0, 0.1, 0, 0, 0, 0.1]], ['skewed', [0.1, 0, 0, 0.03, 0.1, 0, -0.02, 0.04, 0.09]], ['mirrored', [0, 0.1, 0, 0.1, 0, 0, 0, 0, 0.1]]] as const) {
    const n = 75, origin = [0, 1, 2].map(k => (-(steps[k] + steps[3 + k] + steps[6 + k]) * (n - 1)) / 2)
    for (const sign of [1, -1]) {
      const s = isosurface(sample([n, n, n], [...steps], origin, (x, y, z) => sign * ball(x, y, z)), sign * 0.5), r = 1.5, { volume, area } = measure(s)
      near(volume, (4 / 3) * Math.PI * r ** 3, 0.005); near(area, 4 * Math.PI * r * r, 0.005)
      assert.equal(holes(s), 0, name)
      for (let i = 0; i < s.positions.length / 3; i++) {
        const d = at(s, i).map((v, k) => v - [0.1, -0.2, 0.3][k]), nn = s.normals.subarray(3 * i, 3 * i + 3)
        assert.ok(Math.abs(Math.hypot(...d) - r) < 2e-3)
        assert.ok((d[0] * nn[0] + d[1] * nn[1] + d[2] * nn[2]) / r > 0.999, `${name}: a normal points outwards`)
      }
    }
  }
})

test('noise, which has every case, gives a surface without holes', () => {
  let seed = 1
  const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1
  // Closed, because the outermost points are all outside.
  const n = 24, g = sample([n, n, n], [1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0], (x, y, z) => (Math.min(x, y, z) < 1 || Math.max(x, y, z) > n - 2 ? -1 : random()))
  for (const level of [0.001, 0.4, 0.9]) { const s = isosurface(g, level); assert.ok(s.indices.length > 1000); assert.equal(holes(s), 0); assert.ok(measure(s).volume > 0) }
  // At exactly the value of a point, too.
  const steps = isosurface({ ...g, values: g.values.map(v => Math.round(v * 2) / 2) }, 0.5)
  assert.equal(holes(steps), 0); assert.ok(steps.normals.every(Number.isFinite))
  assert.equal(isosurface(g, 2).indices.length, 0)
})

const cube = (o: { head?: string; axes?: string[]; ids?: string; values?: string } = {}) => ['title', 'orbital', o.head ?? '2 0 0 1', ...(o.axes ?? ['2 1 0 0', '2 0 1 0', '3 0 0 0.5']), '8 8.0 0 0 0', '1 1.0 0 0 1.8', ...(o.ids ? [o.ids] : []), o.values ?? '1 2 3 4 5 6\n7 8 9 1.0D-01 1.5-100 -2E+00\n'].join('\n')
test('a cube file is read, in bohr and in Å', () => {
  const c = readCube(cube()), B = 0.529177210903, [g] = c.grids
  assert.deepEqual([c.comment, c.symbols, c.grids.length, c.orbitals], ['title\norbital', ['O', 'H'], 1, undefined])
  assert.ok(Math.abs(c.positions[5] - 1.8 * B) < 1e-6)
  assert.deepEqual([g.size, g.origin[2], g.steps[8]], [[2, 2, 3], B, 0.5 * B])
  // z runs fastest, then y, then x.
  assert.deepEqual([...g.values], [1, 2, 3, 4, 5, 6, 7, 8, 9, 0.1, 0, -2].map(Math.fround))
  const a = readCube(cube({ axes: ['-2 1 0 0', '-2 0 1 0', '-3 0 0 0.5'] }).replace(/\n/g, '\r\n'))
  assert.deepEqual([a.grids[0].origin[2], a.grids[0].steps[8], Math.fround(1.8) === a.positions[5]], [1, 0.5, true])
})
test('a cube file with several orbitals gives a grid for each', () => {
  const two = '1 10 2 20 3 30 4 40 5 50 6 60 7 70 8 80 9 90 10 100 11 110 12 120'
  for (const [head, ids, orbitals] of [['-2 0 0 0', '2 5\n6', [5, 6]], ['2 0 0 0 2', undefined, undefined]] as const) {
    const c = readCube(cube({ head, ids, values: two }))
    assert.deepEqual(c.orbitals, orbitals)
    assert.deepEqual(c.grids.map(g => [g.values[0], g.values[11]]), [[1, 12], [10, 120]])
  }
})
test('a damaged cube file is refused', () => {
  const bad = (o: Parameters<typeof cube>[0], why: RegExp) => assert.throws(() => readCube(cube(o)), why)
  bad({ values: '1 2 3' }, /3 values, and its header promises 12/)
  bad({ values: '1 2 3 4 5 6 7 8 9 10 11 12 13' }, /13 values/)
  bad({ values: '1 2 x' }, /Value 3/)
  bad({ axes: ['2 1 0 0', '-2 0 1 0', '3 0 0 1'] }, /mix/)
  bad({ axes: ['99999 1 0 0', '99999 0 1 0', '3 0 0 1'] }, /promises/)
  bad({ head: 'x' }, /number of atoms/)
  assert.throws(() => readCube('a\nb\n'), /ends in its header/)
})

test('a tube is closed, and a gap in the points is a gap in the tube', () => {
  const one = tube([0, 0, 0, 0, 0, 5], 0.5), two = tube([0, 0, 0, 0, 0, 5, NaN, NaN, NaN, 9, 0, 0, 9, 0, 5, 9, 0, 5], 0.5)
  assert.equal(holes(one), 0)
  assert.equal(two.indices.length, 2 * one.indices.length)
  // An octagon instead of a circle, and round ends.
  const { volume } = measure(one)
  assert.ok(volume > Math.PI * 0.25 * 5 * 0.9 && volume < Math.PI * 0.25 * 5 + (4 / 3) * Math.PI * 0.125, `${volume}`)
})
test('meshes that cannot be drawn are refused', () => {
  const s = tube([0, 0, 0, 1, 0, 0])
  assert.throws(() => meshes([{ ...s, color: 'blue' }]), /#ff8800/)
  assert.throws(() => meshes([{ ...s, opacity: 2 }]), /opacity/)
  assert.throws(() => meshes([{ ...s, indices: new Uint32Array([0, 1, 999]) }]), /corner 999/)
})
