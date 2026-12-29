import type { Trajectory } from '../core/types.ts'
import { makeCell } from '../core/cell.ts'

/** A box of 3m³ water atoms at roughly liquid density, with random orientations and new positions in every frame. Synthetic, for speed only. */
export function waterBox(m: number, frames: number): Trajectory {
  const n = 3 * m ** 3, L = m * 3.1
  let s = 7
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647)
  const symbols: string[] = Array(n)
  for (let i = 0; i < n; i++) symbols[i] = i % 3 ? 'H' : 'O'
  const cell = makeCell([L, 0, 0, 0, L, 0, 0, 0, L])
  const make = () => {
    const p = new Float32Array(3 * n)
    let o = 0
    for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) for (let k = 0; k < m; k++) {
      const c = [i, j, k].map(v => (v + 0.5 + (rnd() - 0.5) * 0.25) * 3.1)
      const a = rnd() * 6.283, z = rnd() * 2 - 1, r = Math.sqrt(1 - z * z)
      const u = [r * Math.cos(a), r * Math.sin(a), z], w = [-Math.sin(a), Math.cos(a), 0]
      p.set(c, o)
      for (const [h, sg] of [[3, 1], [6, -1]]) for (let x = 0; x < 3; x++) p[o + h + x] = c[x] + 0.957 * (0.6129 * u[x] + sg * 0.7902 * w[x])
      o += 9
    }
    return p
  }
  return { n, symbols, frames: Array.from({ length: frames }, make), cells: Array(frames).fill(cell), warnings: [] }
}
