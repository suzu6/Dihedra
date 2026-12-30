import type { Cell } from './types.ts'
import { cellWidths, invert } from './cell.ts'

/** Finds the nearest of a set of atoms to any point, across the periodic boundaries. Set up once per frame. */
export class NearestAtom {
  private cell: Cell
  private inv: Float64Array
  /** Grid steps, first fractional coordinate and its span in each cell direction. */
  private size = [1, 1, 1]
  private low = [0, 0, 0]
  private span = [1, 1, 1]
  /** Thickness of the thinnest grid step: every shell of steps adds at least this much distance. */
  private step: number
  private first: Uint32Array
  private xyz: Float64Array
  private filled: Uint8Array
  private axis: number
  /** The open direction first: its empty steps are then left out in one go. */
  private order: number[]
  private q = [0, 0, 0]
  private c = [0, 0, 0]
  private im = [0, 0, 0]
  private at = [0, 0, 0]
  private f = [0, 0, 0]
  /** From the surface to the last point asked about: unit vector, averaged over the atoms at about the same distance. */
  readonly normal = [0, 0, 0]

  /** `axis` is the open cell direction, in which most of the grid is empty. */
  constructor(pos: ArrayLike<number>, ids: ArrayLike<number>, cell: Cell, axis: number) {
    this.cell = cell; this.axis = axis; this.order = [axis, ...[0, 1, 2].filter(k => k !== axis)]
    const v = (this.inv = invert(cell.m)), w = cellWidths(cell.m), n = ids.length, f = new Float64Array(3 * n), m = cell.m
    for (let k = 0; k < 3; k++) {
      let lo = Infinity, hi = -Infinity
      for (let i = 0; i < n; i++) {
        const p = 3 * ids[i]
        let x = pos[p] * v[k] + pos[p + 1] * v[3 + k] + pos[p + 2] * v[6 + k]
        if (cell.pbc[k]) x -= Math.floor(x)
        f[3 * i + k] = x
        if (x < lo) lo = x
        if (x > hi) hi = x
      }
      if (!cell.pbc[k]) { this.low[k] = lo; this.span[k] = hi - lo + 1e-9 }
      this.size[k] = Math.max(1, Math.min(1024, Math.floor((w[k] * this.span[k]) / 4)))
    }
    // A flat, open direction has a span of almost nothing, and one step there is as good as a thick one.
    this.step = Math.min(...[0, 1, 2].map(k => (this.size[k] === 1 && !cell.pbc[k] ? Infinity : (w[k] * this.span[k]) / this.size[k])))
    const [A, B, C] = this.size, bin = new Uint32Array(n)
    this.first = new Uint32Array(A * B * C + 1); this.xyz = new Float64Array(3 * n); this.filled = new Uint8Array(this.size[axis])
    for (let i = 0; i < n; i++) {
      const c = [0, 1, 2].map(k => Math.min(this.size[k] - 1, Math.floor(((f[3 * i + k] - this.low[k]) / this.span[k]) * this.size[k])))
      bin[i] = (c[0] * B + c[1]) * C + c[2]; this.first[bin[i] + 1]++; this.filled[c[axis]] = 1
    }
    for (let i = 0; i < A * B * C; i++) this.first[i + 1] += this.first[i]
    const fill = this.first.slice()
    for (let i = 0; i < n; i++) { const p = 3 * fill[bin[i]]++; for (let k = 0; k < 3; k++) this.xyz[p + k] = f[3 * i] * m[k] + f[3 * i + 1] * m[3 + k] + f[3 * i + 2] * m[6 + k] }
  }

  /** Calls `see` for every step of the grid in shell r around the last point, with the shift that brings its atoms close. */
  private shell(r: number, see: (from: number, to: number, x: number, y: number, z: number) => void): void {
    const { size, at, first, filled, axis, c, im, order: [K0, K1, K2] } = this, { m, pbc } = this.cell
    const place = (k: number, d: number): boolean => {
      const j = at[k] + d, n = size[k], w = Math.floor(j / n)
      if (w && !pbc[k]) return false
      c[k] = j - w * n; im[k] = w
      return k !== axis || filled[c[k]] === 1
    }
    for (let i = -r; i <= r; i++) if (place(K0, i)) for (let j = -r; j <= r; j++) if (place(K1, j)) {
      const step = Math.abs(i) === r || Math.abs(j) === r ? 1 : Math.max(1, 2 * r)
      for (let k = -r; k <= r; k += step) if (place(K2, k)) {
        const b = (c[0] * size[1] + c[1]) * size[2] + c[2]
        if (first[b] < first[b + 1]) see(first[b], first[b + 1], im[0] * m[0] + im[1] * m[3] + im[2] * m[6], im[0] * m[1] + im[1] * m[4] + im[2] * m[7], im[0] * m[2] + im[1] * m[5] + im[2] * m[8])
      }
    }
  }

  /** Distance from a point to the nearest atom, or Infinity when it is farther than `max`. */
  distance(x: number, y: number, z: number, max: number, withNormal = false): number {
    const { inv: v, xyz, q, at, size, low, span } = this, { m, pbc } = this.cell
    const f = this.f
    for (let k = 0; k < 3; k++) { const s = x * v[k] + y * v[3 + k] + z * v[6 + k]; f[k] = pbc[k] ? s - Math.floor(s) : s }
    for (let k = 0; k < 3; k++) { q[k] = f[0] * m[k] + f[1] * m[3 + k] + f[2] * m[6 + k]; at[k] = Math.max(0, Math.min(size[k] - 1, Math.floor(((f[k] - low[k]) / span[k]) * size[k]))) }
    let best = max * max, found = false
    const near = (a: number, b: number, X: number, Y: number, Z: number) => {
      for (let i = 3 * a; i < 3 * b; i += 3) { const d = (q[0] - xyz[i] - X) ** 2 + (q[1] - xyz[i + 1] - Y) ** 2 + (q[2] - xyz[i + 2] - Z) ** 2; if (d <= best) { best = d; found = true } }
    }
    // Shell r + 1 is at least r steps away. A point outside an open cell starts from the edge of the grid, which only adds to that.
    const last = (reach: number) => Math.min(4096, Math.ceil(reach / this.step))
    for (let r = 0; r <= last(Math.sqrt(best)); r++) this.shell(r, near)
    if (!found) return Infinity
    const d = Math.sqrt(best)
    if (withNormal) {
      const n = this.normal, R = d + 4 * SOFT
      n.fill(0)
      const add = (a: number, b: number, X: number, Y: number, Z: number) => {
        for (let i = 3 * a; i < 3 * b; i += 3) {
          const u = q[0] - xyz[i] - X, w = q[1] - xyz[i + 1] - Y, t = q[2] - xyz[i + 2] - Z, l = Math.sqrt(u * u + w * w + t * t)
          if (l < R) { const g = Math.exp(-((l - d) / SOFT)); n[0] += g * u; n[1] += g * w; n[2] += g * t }
        }
      }
      for (let r = 0; r <= last(R); r++) this.shell(r, add)
      const l = Math.hypot(n[0], n[1], n[2]) || 1
      for (let k = 0; k < 3; k++) n[k] /= l
    }
    return d
  }
}
/** Atoms farther than the nearest one by this many Å count 1/e as much for the direction of the surface. */
const SOFT = 1
