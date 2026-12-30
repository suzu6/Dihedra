import type { Trajectory } from '../core/types.ts'
import { makeCell } from '../core/cell.ts'
import { findBonds } from '../core/bonds.ts'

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

/** A platinum slab of m × m × 4 atoms under `layers` layers of water, which vibrates about fixed places and returns to the first frame. Synthetic, for speed only. */
export function platinumWater(m: number, layers: number, frames: number): Trajectory {
  const a = 2.77, L = m * a, w = Math.floor(L / 3.1), g = L / w, slab = 4 * m * m, n = slab + 3 * w * w * layers
  let s = 11
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647)
  const symbols: string[] = Array(n).fill('Pt'), rest = new Float32Array(3 * n), swing = new Float32Array(3 * n), phase = new Float32Array(n)
  let i = 0
  for (let k = 0; k < 4; k++) for (let x = 0; x < m; x++) for (let y = 0; y < m; y++, i++) {
    rest.set([(x + (k % 2) / 2) * a, (y + (k % 2) / 2) * a, k * 1.96], 3 * i)
    for (let c = 0; c < 3; c++) swing[3 * i + c] = (rnd() - 0.5) * 0.2
    phase[i] = rnd() * 6.283
  }
  for (let k = 0; k < layers; k++) for (let x = 0; x < w; x++) for (let y = 0; y < w; y++, i += 3) {
    const o = [(x + 0.5) * g, (y + 0.5) * g, 8.7 + k * 3.1].map(v => v + (rnd() - 0.5) * 0.7), d = [0, 1, 2].map(() => (rnd() - 0.5) * 1.1)
    const t = rnd() * 6.283, z = rnd() * 2 - 1, r = Math.sqrt(1 - z * z), u = [r * Math.cos(t), r * Math.sin(t), z], v = [-Math.sin(t), Math.cos(t), 0], f = rnd() * 6.283
    for (let h = 0; h < 3; h++) {
      symbols[i + h] = h ? 'H' : 'O'; phase[i + h] = f
      for (let c = 0; c < 3; c++) { rest[3 * (i + h) + c] = o[c] + (h ? 0.957 * (0.6129 * u[c] + (h === 1 ? 0.7902 : -0.7902) * v[c]) : 0); swing[3 * (i + h) + c] = d[c] }
    }
  }
  const make = (_: unknown, f: number) => {
    const p = new Float32Array(3 * n)
    for (let j = 0; j < n; j++) { const q = Math.sin((6.2832 * f) / frames + phase[j]); for (let c = 0; c < 3; c++) p[3 * j + c] = rest[3 * j + c] + q * swing[3 * j + c] }
    return p
  }
  return { n, symbols, frames: Array.from({ length: frames }, make), cells: Array(frames).fill(makeCell([L, 0, 0, 0, L, 0, 0, 0, 40 + layers * 3.1], [true, true, false])), warnings: [] }
}
/** Its bonds in every frame. The random places put some molecules so close together that they would seem bonded, and those are left out. */
export function platinumWaterBonds(t: Trajectory): Uint32Array {
  const all = findBonds(t.frames[0], t.symbols, t.cells[0]), slab = t.symbols.indexOf('O'), out = new Uint32Array(all.length)
  const part = (i: number) => (i < slab ? -1 : Math.floor((i - slab) / 3))
  let o = 0
  for (let k = 0; k < all.length; k += 2) if (part(all[k]) === part(all[k + 1])) { out[o++] = all[k]; out[o++] = all[k + 1] }
  return out.slice(0, o)
}
