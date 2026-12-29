import type { Cell } from './types.ts'
import { cellWidths, invert, minImage } from './cell.ts'

/**
 * Sorts the listed atoms into a grid of boxes at least `cut` wide, so the cost grows with the number of atoms and not its square.
 * Returns visit(i, f), which calls f(j, r²) for every listed atom j ≠ i within `cut` of atom i, at its nearest image.
 * With a periodic cell, `cut` must not exceed half the smallest cell width.
 */
export function neighbours(pos: ArrayLike<number>, ids: Uint32Array, cell: Cell | null, cut: number): (i: number, f: (j: number, r2: number) => void) => void {
  // Fractional coordinates of the cell, or of the bounding box when there is none.
  const box = cell?.m ?? new Float64Array(9)
  const o = [0, 0, 0]
  if (!cell) for (let k = 0; k < 3; k++) {
    let [lo, hi] = [Infinity, -Infinity]
    for (const i of ids) { lo = Math.min(lo, pos[3 * i + k]); hi = Math.max(hi, pos[3 * i + k]) }
    o[k] = lo; box[4 * k] = hi - lo + 1e-3
  }
  const pbc = cell?.pbc ?? [false, false, false]
  const inv = invert(box), most = Math.max(1, Math.ceil(Math.cbrt(ids.length)) * 2)
  const g = cellWidths(box).map(w => Math.max(1, Math.min(most, Math.floor(w / cut))))
  const where = (i: number, k: number): number => {
    let f = (pos[3 * i] - o[0]) * inv[k] + (pos[3 * i + 1] - o[1]) * inv[3 + k] + (pos[3 * i + 2] - o[2]) * inv[6 + k]
    if (pbc[k]) f -= Math.floor(f)
    return Math.max(0, Math.min(g[k] - 1, Math.floor(f * g[k])))
  }
  // Counting sort: the atoms of each box end up next to each other in memory.
  const box1 = new Uint32Array(ids.length), start = new Uint32Array(g[0] * g[1] * g[2] + 1)
  ids.forEach((i, a) => { const c = where(i, 0) + g[0] * (where(i, 1) + g[1] * where(i, 2)); box1[a] = c; start[c + 1]++ })
  for (let c = 0; c < start.length - 1; c++) start[c + 1] += start[c]
  const fill = start.slice(), order = new Uint32Array(ids.length), xyz = new Float64Array(ids.length * 3)
  ids.forEach((i, a) => { const s = fill[box1[a]]++; order[s] = i; for (let k = 0; k < 3; k++) xyz[3 * s + k] = pos[3 * i + k] })
  const around = [0, 1, 2].map(k => Array.from({ length: g[k] }, (_, c) => {
    const s = new Set<number>()
    for (let e = -1; e <= 1; e++) { const v = c + e; if (pbc[k]) s.add((v + g[k]) % g[k]); else if (v >= 0 && v < g[k]) s.add(v) }
    return [...s]
  }))
  const mi = minImage(cell), d = new Float64Array(3), c2 = cut * cut
  return (i, f) => {
    const [x, y, z] = [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]]
    const [ax, ay, az] = [around[0][where(i, 0)], around[1][where(i, 1)], around[2][where(i, 2)]]
    for (const w of az) for (const v of ay) for (const u of ax) {
      const c = u + g[0] * (v + g[1] * w)
      for (let s = start[c]; s < start[c + 1]; s++) {
        if (order[s] === i) continue
        d[0] = xyz[3 * s] - x; d[1] = xyz[3 * s + 1] - y; d[2] = xyz[3 * s + 2] - z
        mi(d)
        const r2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2]
        if (r2 < c2) f(order[s], r2)
      }
    }
  }
}
