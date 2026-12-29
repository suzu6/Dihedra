import type { Cell } from './types.ts'

export type MinImage = (d: Float64Array | number[]) => void

export function cellVolume(m: ArrayLike<number>): number {
  return Math.abs(m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]))
}

/** Rows of the inverse map: fractional = d · inv, laid out so that f_i = Σ_j d_j inv[j*3+i]. */
export function invert(m: ArrayLike<number>): Float64Array {
  const [a, b, c, d, e, f, g, h, i] = Array.from(m)
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  return Float64Array.from([e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d], v => v / det)
}

/** Perpendicular widths of the cell along a, b, c. */
export function cellWidths(m: ArrayLike<number>): [number, number, number] {
  const inv = invert(m)
  const w = (k: number) => 1 / Math.hypot(inv[k], inv[3 + k], inv[6 + k])
  return [w(0), w(1), w(2)]
}

/**
 * Returns a function that replaces a displacement by its shortest periodic image, in place.
 * Rounding fractional coordinates alone is wrong for skewed cells, so those also search the neighbouring images.
 */
export function minImage(cell: Cell | null): MinImage {
  if (!cell) return () => {}
  const { m, pbc } = cell
  const [pa, pb, pc] = pbc
  const orthogonal = !m[1] && !m[2] && !m[3] && !m[5] && !m[6] && !m[7]
  if (orthogonal) {
    const [lx, ly, lz] = [m[0], m[4], m[8]]
    return d => {
      if (pa) d[0] -= lx * Math.round(d[0] / lx)
      if (pb) d[1] -= ly * Math.round(d[1] / ly)
      if (pc) d[2] -= lz * Math.round(d[2] / lz)
    }
  }
  const v = invert(m)
  // How many images to search: enough to cover the longest cell diagonal in units of each width.
  const w = cellWidths(m)
  const reach = [0, 1, 2].map(k => (pbc[k] ? Math.min(3, Math.ceil((Math.hypot(m[0], m[1], m[2]) + Math.hypot(m[3], m[4], m[5]) + Math.hypot(m[6], m[7], m[8])) / 2 / w[k])) : 0))
  return d => {
    const [x, y, z] = [d[0], d[1], d[2]]
    const fa = pa ? Math.round(x * v[0] + y * v[3] + z * v[6]) : 0
    const fb = pb ? Math.round(x * v[1] + y * v[4] + z * v[7]) : 0
    const fc = pc ? Math.round(x * v[2] + y * v[5] + z * v[8]) : 0
    const x0 = x - fa * m[0] - fb * m[3] - fc * m[6]
    const y0 = y - fa * m[1] - fb * m[4] - fc * m[7]
    const z0 = z - fa * m[2] - fb * m[5] - fc * m[8]
    let best = Infinity
    for (let i = -reach[0]; i <= reach[0]; i++)
      for (let j = -reach[1]; j <= reach[1]; j++)
        for (let k = -reach[2]; k <= reach[2]; k++) {
          const X = x0 + i * m[0] + j * m[3] + k * m[6]
          const Y = y0 + i * m[1] + j * m[4] + k * m[7]
          const Z = z0 + i * m[2] + j * m[5] + k * m[8]
          const r = X * X + Y * Y + Z * Z
          if (r < best - 1e-12) { best = r; d[0] = X; d[1] = Y; d[2] = Z }
        }
  }
}

/** Builds a cell, or null if the vectors span no volume. */
export function makeCell(m: ArrayLike<number>, pbc: [boolean, boolean, boolean] = [true, true, true]): Cell | null {
  if (m.length !== 9 || !(cellVolume(m) > 1e-6) || !pbc.some(Boolean)) return null
  return { m: Float64Array.from(m), pbc }
}
