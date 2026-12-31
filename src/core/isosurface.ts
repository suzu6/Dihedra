import { invert } from './cell.ts'
import type { Grid } from './cube.ts'

/** Triangles with a normal at every corner. */
export type Surface = {
  /** xyzxyz… in Å. */
  positions: Float32Array
  normals: Float32Array
  /** Three corners for each triangle, counterclockwise as seen from outside. */
  indices: Uint32Array
}

/*
 * Marching cubes. Corner c of a cell is at (c & 1, c >> 1 & 1, c >> 2), and an edge is 8 × its direction + the corner it starts from.
 * The usual table of 256 cases is made here from one rule: on every face, corners inside the surface are kept apart. Two cells
 * that share a face then agree about it, so the surface has no holes, which the original table of 1987 had.
 */
let table: number[][] | undefined
function cases(): number[][] {
  // The corners of each face, counterclockwise from outside.
  const faces: number[][] = []
  for (let a = 0; a < 3; a++) {
    const u = 1 << ((a + 1) % 3), v = 1 << ((a + 2) % 3), w = 1 << a
    faces.push([w, w | u, w | u | v, w | v], [0, v, u | v, u])
  }
  const edge = (p: number, q: number) => 8 * Math.log2(p ^ q) + (p & q)
  return Array.from({ length: 256 }, (_, inside) => {
    const next = new Map<number, number>(), out: number[] = []
    for (const f of faces) for (let i = 0; i < 4; i++) {
      // A run of inside corners begins at i. The line around it leaves the face where the run ends.
      if (!(inside >> f[i] & 1) || inside >> f[(i + 3) % 4] & 1) continue
      let j = i
      while (inside >> f[(j + 1) % 4] & 1) j++
      next.set(edge(f[(i + 3) % 4], f[i]), edge(f[j % 4], f[(j + 1) % 4]))
    }
    while (next.size) {
      const loop: number[] = []
      for (let e = next.keys().next().value!; next.has(e);) { loop.push(e); const to = next.get(e)!; next.delete(e); e = to }
      for (let i = 2; i < loop.length; i++) out.push(loop[0], loop[i - 1], loop[i])
    }
    return out
  })
}

/**
 * The surface where a grid has the value `level`. It encloses what is above a positive level, and what is below a negative one, so the
 * two signs of an orbital are isosurface(grid, 0.02) and isosurface(grid, -0.02). It is open where it leaves the grid.
 */
export function isosurface({ origin, steps, size: [nx, ny, nz], values: f }: Grid, level: number): Surface {
  if (!Number.isFinite(level)) throw new Error('level must be a number.')
  if (f.length !== nx * ny * nz) throw new Error(`The grid has ${f.length} values, and its size needs ${nx * ny * nz}.`)
  table ??= cases()
  const sign = level < 0 ? -1 : 1, stride = [ny * nz, nz, 1], size = [nx, ny, nz], inv = invert(steps)
  // A left-handed grid would turn every triangle around.
  const flip = steps[0] * (steps[4] * steps[8] - steps[5] * steps[7]) - steps[1] * (steps[3] * steps[8] - steps[5] * steps[6]) + steps[2] * (steps[3] * steps[7] - steps[4] * steps[6]) < 0
  if (!inv.every(Number.isFinite)) throw new Error('The directions of the grid lie in one plane.')
  const pos: number[] = [], nor: number[] = [], tri: number[] = []
  // The corners made on the edges that start in this layer of points and in the next one.
  const layer = 3 * ny * nz, made = new Int32Array(2 * layer).fill(-1)
  const p = [0, 0, 0], q = [0, 0, 0]
  /** Slope along direction k at a point, per step. */
  const slope = (o: number, c: number[], k: number): number => {
    const lo = c[k] > 0 ? 1 : 0, hi = c[k] < size[k] - 1 ? 1 : 0
    return lo + hi ? (f[o + hi * stride[k]] - f[o - lo * stride[k]]) / (lo + hi) : 0
  }
  const corner = (x: number, y: number, z: number, e: number): number => {
    const a = e >> 3
    p[0] = x + (e & 1); p[1] = y + (e >> 1 & 1); p[2] = z + (e >> 2 & 1)
    const slot = (p[0] & 1) * layer + 3 * (p[1] * nz + p[2]) + a
    if (made[slot] >= 0) return made[slot]
    const o = p[0] * stride[0] + p[1] * nz + p[2], o2 = o + stride[a], t = (level - f[o]) / (f[o2] - f[o])
    q[0] = p[0]; q[1] = p[1]; q[2] = p[2]; q[a]++
    const g = [0, 1, 2].map(k => { const s = slope(o, p, k); return s + t * (slope(o2, q, k) - s) })
    // Slopes per step become slopes per Å. The normal points towards smaller values, or larger ones for a negative level.
    const n = [0, 1, 2].map(k => -sign * (inv[3 * k] * g[0] + inv[3 * k + 1] * g[1] + inv[3 * k + 2] * g[2]))
    let l = Math.hypot(...n)
    if (!(l > 0)) { const s = sign * f[o] > sign * level ? 1 : -1; for (let k = 0; k < 3; k++) n[k] = s * steps[3 * a + k]; l = Math.hypot(...n) }
    nor.push(n[0] / l, n[1] / l, n[2] / l)
    for (let k = 0; k < 3; k++) pos.push(origin[k] + p[0] * steps[k] + p[1] * steps[3 + k] + p[2] * steps[6 + k] + t * steps[3 * a + k])
    return (made[slot] = pos.length / 3 - 1)
  }
  const up = sign * level, above = (o: number) => (sign * f[o] > up ? 1 : 0)
  for (let x = 0; x < nx - 1; x++) {
    made.fill(-1, ((x + 1) & 1) * layer, ((x + 1) & 1) * layer + layer)
    for (let y = 0; y < ny - 1; y++) {
      // The four corners at one z, which the next cell uses again.
      const row = x * stride[0] + y * nz, X = stride[0], face = (o: number) => above(o) | above(o + X) << 1 | above(o + nz) << 2 | above(o + X + nz) << 3
      let low = face(row)
      for (let z = 0; z < nz - 1; z++) {
        const high = face(row + z + 1), c = low | high << 4
        low = high
        if (c && c !== 255) { const t = table[c]; for (let i = 0; i < t.length; i += 3) tri.push(corner(x, y, z, t[i]), corner(x, y, z, t[i + (flip ? 2 : 1)]), corner(x, y, z, t[i + (flip ? 1 : 2)])) }
      }
    }
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(nor), indices: new Uint32Array(tri) }
}

/** A round line through points in Å, such as the path of an atom. A point that is not a number, as in NaN, NaN, NaN, starts a new piece. */
export function tube(points: ArrayLike<number>, radius = 0.06): Surface {
  if (!(radius > 0)) throw new Error('radius must be above 0.')
  const SIDES = 8, pos: number[] = [], nor: number[] = [], tri: number[] = []
  // Each piece is a cylinder with round ends, so any turn looks right: [along the axis, away from it, which end].
  const RINGS = [[-0.71, 0.71, 0], [0, 1, 0], [0, 1, 1], [0.71, 0.71, 1]]
  for (let i = 0; i + 5 < points.length; i += 3) {
    const a = [points[i], points[i + 1], points[i + 2]], b = [points[i + 3], points[i + 4], points[i + 5]], d = b.map((v, k) => v - a[k]), l = Math.hypot(...d)
    if (!(l > 0) || !Number.isFinite(l)) continue
    for (let k = 0; k < 3; k++) d[k] /= l
    const w = Math.abs(d[0]) < 0.6 ? [1, 0, 0] : [0, 1, 0], cross = (s: number[], t: number[]) => [s[1] * t[2] - s[2] * t[1], s[2] * t[0] - s[0] * t[2], s[0] * t[1] - s[1] * t[0]]
    const u = cross(d, w), ul = Math.hypot(...u); for (let k = 0; k < 3; k++) u[k] /= ul
    const v = cross(d, u), first = pos.length / 3
    const add = (n: number[], end: number) => { for (let k = 0; k < 3; k++) { nor.push(n[k]); pos.push((end ? b : a)[k] + radius * n[k]) } }
    add(d.map(x => -x), 0)
    for (const [along, away, end] of RINGS) for (let s = 0; s < SIDES; s++) { const c = away * Math.cos((2 * Math.PI * s) / SIDES), e = away * Math.sin((2 * Math.PI * s) / SIDES); add(d.map((x, k) => along * x + c * u[k] + e * v[k]), end) }
    add(d, 1)
    const at = (ring: number, s: number) => first + 1 + ring * SIDES + (s % SIDES), last = first + 1 + RINGS.length * SIDES
    for (let s = 0; s < SIDES; s++) {
      tri.push(first, at(0, s + 1), at(0, s), last, at(RINGS.length - 1, s), at(RINGS.length - 1, s + 1))
      for (let r = 0; r + 1 < RINGS.length; r++) tri.push(at(r, s), at(r, s + 1), at(r + 1, s), at(r, s + 1), at(r + 1, s + 1), at(r + 1, s))
    }
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(nor), indices: new Uint32Array(tri) }
}
