import type { Trajectory } from '../core/types.ts'
import type { View } from '../spec.ts'
import { findBonds, metalMask, waterMask, without } from '../core/bonds.ts'
import { covalentRadius, elementColor, vdwRadius } from '../core/elements.ts'
import { minImage } from '../core/cell.ts'

/** Above this many atoms bonds are not searched for, and atoms are drawn larger instead. */
export const BOND_LIMIT = 1_500_000

/** How fast atoms behind the centre fade into the background, per Å. At most 0.7. Small molecules barely need it. */
export const fogPerAngstrom = (n: number, v: View): number => (n > 100 ? 0.55 : 0.12) / v.extent

/**
 * The outlined style, the same in both renderers. An outline lies behind the rim of its atom or bond, and the further out, the deeper:
 * from `near` to `far` Å. So whatever is close behind covers most of it. The line is thin between bonded atoms, and full in front of
 * other molecules and the background. `width` is relative to the radius, which counts as at least `least` Å, and the line is at most
 * `most` of the shorter side of the picture. A radius below `small` times that makes it thinner still, so a system seen from afar does
 * not turn black. With depth it fades `fade` times as fast as the colours, which keeps a crowded background quiet.
 */
export const INK = { width: 0.18, least: 0.4, most: 0.005, small: 1.8, near: 0.15, far: 1.8, fade: 1.5 }
/** The shadow is what lies outside a circle, in radii from the centre of the ball, right and up. */
export const TONE = { x: -0.22, y: 0.28, r: 1.05, dark: 0.2 }

/** What both renderers draw: which atoms, how large, which colour, and the bonds between them. */
export class Scene {
  readonly t: Trajectory
  readonly water: Uint8Array
  /** Atoms of a metal slab or particle. They are drawn as touching balls, and the bonds among them are left out. */
  readonly metal: Uint8Array
  readonly colors: string[]
  /** How many frames of bonds to keep. */
  keep = 64
  private radii: Float32Array
  private vdw: Float32Array
  /** Size of each atom relative to the others, or null when all are drawn alike. */
  sizes: Float32Array | null = null
  private cache = new Map<number, Uint32Array>()
  /** `first` is the bonds of frame 0, when they are known already. */
  constructor(t: Trajectory, first?: Uint32Array) {
    this.t = t
    this.colors = t.symbols.map(elementColor)
    this.radii = Float32Array.from(t.symbols, covalentRadius); this.vdw = Float32Array.from(t.symbols, vdwRadius)
    first ??= t.n > BOND_LIMIT ? new Uint32Array() : findBonds(t.frames[0], t.symbols, t.cells[0])
    this.water = waterMask(first, t.symbols)
    this.metal = metalMask(first, t.symbols)
    this.setBonds(0, first)
  }
  /** Replaces the colours of elements where `of` names one. */
  recolor(of: (atom: number, symbol: string) => string | undefined): void { this.t.symbols.forEach((s, i) => { this.colors[i] = of(i, s) ?? elementColor(s) }) }
  /** Bonds are found again for every frame, so reactions show. */
  bonds(frame: number): Uint32Array {
    if (this.t.n > BOND_LIMIT) return new Uint32Array()
    return this.cache.get(frame) ?? this.setBonds(frame, findBonds(this.t.frames[frame], this.t.symbols, this.t.cells[frame]))
  }
  hasBonds(frame: number): boolean { return this.t.n > BOND_LIMIT || this.cache.has(frame) }
  /** Takes the bonds of a frame that were found elsewhere. */
  setBonds(frame: number, all: Uint32Array): Uint32Array {
    const b = this.metal.includes(1) ? without(all, this.metal) : all
    if (this.cache.size > this.keep) this.cache.delete(this.cache.keys().next().value!)
    this.cache.set(frame, b)
    return b
  }
  dropBonds(frame: number): void { this.cache.delete(frame) }
  visible(i: number, v: View): boolean { return !(this.water[i] && v.solvent === 'hide') }
  radius(i: number, v: View): number {
    const r = this.radii[i], scale = v.atomScale * (this.sizes ? this.sizes[i] : 1)
    if (this.metal[i] || this.t.n > BOND_LIMIT) return Math.min(1.6, r) * scale
    const base = (v.spheres === 'vdw' ? this.vdw[i] : 0.14 + r * 0.32) * scale
    return this.water[i] && v.solvent === 'thin' ? base * 0.42 : base
  }
  bondRadius(i: number, v: View): number { return v.spheres === 'vdw' ? 0 : (this.water[i] && v.solvent === 'thin' ? 0.05 : 0.115) * v.atomScale * v.bondScale }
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
