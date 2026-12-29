import type { Trajectory } from '../core/types.ts'
import type { View } from '../spec.ts'
import { findBonds, waterMask } from '../core/bonds.ts'
import { covalentRadius, elementColor } from '../core/elements.ts'
import { minImage } from '../core/cell.ts'

/** Above this many atoms bonds are not searched for, and atoms are drawn larger instead. */
export const BOND_LIMIT = 60_000

/** How fast atoms behind the centre fade into the background, per Å. At most 0.7. Small molecules barely need it. */
export const fogPerAngstrom = (n: number, v: View): number => (n > 100 ? 0.55 : 0.12) / v.extent

/** What both renderers draw: which atoms, how large, which colour, and the bonds between them. */
export class Scene {
  readonly t: Trajectory
  readonly water: Uint8Array
  readonly colors: string[]
  private cache = new Map<number, Uint32Array>()
  constructor(t: Trajectory) {
    this.t = t
    this.colors = t.symbols.map(elementColor)
    this.water = waterMask(this.bonds(0), t.symbols)
  }
  /** Bonds are found again for every frame, so reactions show. */
  bonds(frame: number): Uint32Array {
    if (this.t.n > BOND_LIMIT) return new Uint32Array()
    let b = this.cache.get(frame)
    if (!b) {
      if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value!)
      this.cache.set(frame, (b = findBonds(this.t.frames[frame], this.t.symbols, this.t.cells[frame])))
    }
    return b
  }
  visible(i: number, v: View): boolean { return !(this.water[i] && v.solvent === 'hide') }
  radius(i: number, v: View): number {
    const r = covalentRadius(this.t.symbols[i])
    if (this.t.n > BOND_LIMIT) return Math.min(1.6, r) * v.atomScale
    const base = (0.14 + r * 0.32) * v.atomScale
    return this.water[i] && v.solvent === 'thin' ? base * 0.42 : base
  }
  bondRadius(i: number, v: View): number { return (this.water[i] && v.solvent === 'thin' ? 0.05 : 0.115) * v.atomScale }
  /** Half bonds as [atom, ax, ay, az, bx, by, bz]. Each half starts at its own atom, so a bond across the boundary is drawn on both sides. */
  halfBonds(frame: number, v: View): Float32Array {
    const b = this.bonds(frame), p = this.t.frames[frame], mi = minImage(this.t.cells[frame])
    const out = new Float32Array(b.length * 7)
    const d = [0, 0, 0]
    let o = 0
    for (let k = 0; k < b.length; k += 2) {
      const [i, j] = [b[k], b[k + 1]]
      if (!this.visible(i, v)) continue
      for (let x = 0; x < 3; x++) d[x] = p[3 * j + x] - p[3 * i + x]
      mi(d)
      for (const [a, s] of [[i, 0.5], [j, -0.5]] as const) {
        out[o++] = a
        for (let x = 0; x < 3; x++) out[o++] = p[3 * a + x]
        for (let x = 0; x < 3; x++) out[o++] = p[3 * a + x] + d[x] * s
      }
    }
    return out.subarray(0, o)
  }
}
