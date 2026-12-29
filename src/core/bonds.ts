import type { Cell } from './types.ts'
import { neighbours } from './neighbours.ts'
import { cellWidths, invert } from './cell.ts'
import { covalentRadius, isMetal } from './elements.ts'
import { Arena, kernels } from './kernels.ts'
import { molecules } from './molecules.ts'

/** Pairs i<j closer than the sum of covalent radii + tolerance, across periodic boundaries. In no particular order. */
export function findBonds(pos: ArrayLike<number>, symbols: string[], cell: Cell | null, tol = 0.4): Uint32Array {
  const n = symbols.length
  if (n < 2) return new Uint32Array()
  const radius = new Map<string, number>()
  const rad = Float32Array.from(symbols, s => { let r = radius.get(s); if (r === undefined) radius.set(s, (r = covalentRadius(s))); return r })
  const cut = 2 * rad.reduce((a, b) => Math.max(a, b), 0) + tol
  const pbc = cell?.pbc ?? [false, false, false]
  // Boxes at least as wide as the longest bond, in the cell or in the bounding box. Along an open direction atoms may lie outside the cell,
  // and then all those beyond a face share the last box.
  const o = [0, 0, 0], m = cell?.m ?? new Float64Array(9)
  if (!cell) for (let k = 0; k < 3; k++) {
    let [lo, hi] = [Infinity, -Infinity]
    for (let i = k; i < 3 * n; i += 3) { if (pos[i] < lo) lo = pos[i]; if (pos[i] > hi) hi = pos[i] }
    o[k] = lo; m[4 * k] = hi - lo + 1e-3
  }
  const most = Math.max(1, Math.ceil(Math.cbrt(n)) * 2)
  // The 1e-6 leaves room for rounding, so that a bond of exactly the longest length cannot skip a box.
  const g = cellWidths(m).map(w => Math.max(1, Math.min(most, Math.floor(w / (cut + 1e-6)))))
  // With fewer than three boxes around a periodic direction, the box on the left is also the one on the right.
  if (g.some((c, k) => pbc[k] && c < 3)) return small(pos, rad, cell, cut, tol)
  const grid: Grid = { n, m, inv: invert(m), o, g, pbc: pbc.map(Number), tol: Math.fround(tol) }
  const k = kernels()
  return k ? compiled(k, pos, rad, grid) : plain(pos, rad, grid)
}
type Grid = { n: number; m: ArrayLike<number>; inv: Float64Array; o: number[]; g: number[]; pbc: number[]; tol: number }

function small(pos: ArrayLike<number>, rad: Float32Array, cell: Cell | null, cut: number, tol: number): Uint32Array {
  const n = rad.length, near = neighbours(pos, Uint32Array.from({ length: n }, (_, i) => i), cell, cut), out: number[] = []
  for (let i = 0; i < n; i++) near(i, (j, r2) => {
    const c = rad[i] + rad[j] + tol
    if (j > i && r2 < c * c && r2 > 0.16) out.push(i, j)
  })
  return Uint32Array.from(out)
}

function compiled(k: NonNullable<ReturnType<typeof kernels>>, pos: ArrayLike<number>, rad: Float32Array, { n, m, inv, o, g, pbc, tol }: Grid): Uint32Array {
  for (let room = 2 * n; ; ) {
    const a = new Arena(k), boxes = g[0] * g[1] * g[2]
    const args = [a.f32(pos), a.f32(rad), a.f64(m), a.f64(inv), a.f64(o), a.i32(g), a.i32(pbc)] as const
    const work = [a.take(4 * n), a.take(4 * boxes + 4), a.take(4 * boxes), a.take(4 * n), a.take(16 * n)] as const, out = a.take(8 * room)
    const found = k.bonds(n, ...args, tol, ...work, out, room)
    if (found <= room) return new Uint32Array(k.memory.buffer, out, 2 * found).slice()
    room = found
  }
}

/** The same steps as bonds() in wasm/kernels.c, with the same rounding to 32 bits, so that both find the same bonds in the same order. */
function plain(pos: ArrayLike<number>, rad: Float32Array, { n, m, inv, o, g, pbc, tol }: Grid): Uint32Array {
  const f32 = Math.fround, [gx, gy, gz] = g, boxes = gx * gy * gz
  const at = new Uint32Array(n), start = new Uint32Array(boxes + 1), ord = new Uint32Array(n), S = new Float32Array(4 * n), w = [0, 0, 0], q = [0, 0, 0]
  const locate = (i: number) => {
    const x = pos[3 * i] - o[0], y = pos[3 * i + 1] - o[1], z = pos[3 * i + 2] - o[2]
    for (let k = 0; k < 3; k++) {
      let f = x * inv[k] + y * inv[3 + k] + z * inv[6 + k]
      w[k] = pbc[k] ? Math.floor(f) : 0
      f -= w[k]
      const c = Math.trunc(f * g[k])
      q[k] = c > 0 ? Math.min(c, g[k] - 1) : 0
    }
  }
  for (let i = 0; i < n; i++) { locate(i); start[(at[i] = q[0] + gx * (q[1] + gy * q[2])) + 1]++ }
  for (let c = 0; c < boxes; c++) start[c + 1] += start[c]
  const fill = start.slice()
  for (let i = 0; i < n; i++) {
    locate(i)
    const s = fill[at[i]]++
    ord[s] = i
    for (let k = 0; k < 3; k++) S[4 * s + k] = pos[3 * i + k] - o[k] - w[0] * m[k] - w[1] * m[3 + k] - w[2] * m[6 + k]
    S[4 * s + 3] = rad[i]
  }
  let out = new Uint32Array(4 * n), e = 0
  for (let z = 0; z < gz; z++) for (let y = 0; y < gy; y++) for (let x = 0; x < gx; x++) {
    const c = x + gx * (y + gy * z), s0 = start[c], s1 = start[c + 1]
    if (s0 === s1) continue
    for (let k = 13; k < 27; k++) {
      let u = x + (k % 3) - 1, v = y + (Math.trunc(k / 3) % 3) - 1, l = z + Math.trunc(k / 9) - 1, a = 0, b = 0, d = 0
      if (u < 0) { if (!pbc[0]) continue; u += gx; a = -1 } else if (u >= gx) { if (!pbc[0]) continue; u -= gx; a = 1 }
      if (v < 0) { if (!pbc[1]) continue; v += gy; b = -1 } else if (v >= gy) { if (!pbc[1]) continue; v -= gy; b = 1 }
      if (l >= gz) { if (!pbc[2]) continue; l -= gz; d = 1 }
      const h = u + gx * (v + gy * l), t0 = start[h], t1 = start[h + 1]
      if (t0 === t1) continue
      const X = f32(a * m[0] + b * m[3] + d * m[6]), Y = f32(a * m[1] + b * m[4] + d * m[7]), Z = f32(a * m[2] + b * m[5] + d * m[8])
      for (let s = s0; s < s1; s++) {
        const px = f32(S[4 * s] - X), py = f32(S[4 * s + 1] - Y), pz = f32(S[4 * s + 2] - Z), reach = f32(S[4 * s + 3] + tol)
        for (let t = k === 13 ? s + 1 : t0; t < t1; t++) {
          const dx = f32(S[4 * t] - px), dy = f32(S[4 * t + 1] - py), dz = f32(S[4 * t + 2] - pz), c = f32(S[4 * t + 3] + reach)
          const r2 = f32(f32(f32(dx * dx) + f32(dy * dy)) + f32(dz * dz))
          if (r2 < f32(c * c) && r2 > NEAR) {
            if (e + 2 > out.length) { const more = new Uint32Array(2 * out.length); more.set(out); out = more }
            const i = ord[s], j = ord[t]
            out[e++] = i < j ? i : j; out[e++] = i < j ? j : i
          }
        }
      }
    }
  }
  return out.slice(0, e)
}
/** Atoms closer than 0.4 Å are one atom written twice, and not a bond. */
const NEAR = Math.fround(0.16)

/** Marks the atoms of water molecules: an O bonded to exactly two H, and nothing else bonded to them. */
export function waterMask(bonds: Uint32Array, symbols: string[]): Uint8Array {
  const n = symbols.length, count = new Uint8Array(n), hydrogens = new Uint8Array(n), mask = new Uint8Array(n)
  const add = (i: number, j: number) => { if (count[i] < 255) count[i]++; if (symbols[j] === 'H' && hydrogens[i] < 255) hydrogens[i]++ }
  for (let k = 0; k < bonds.length; k += 2) { add(bonds[k], bonds[k + 1]); add(bonds[k + 1], bonds[k]) }
  const oxygen = (i: number) => symbols[i] === 'O' && count[i] === 2 && hydrogens[i] === 2
  // An oxygen counts only if both of its hydrogens have no other partner.
  const good = new Uint8Array(n)
  const pairs = (f: (o: number, h: number) => void) => {
    for (let k = 0; k < bonds.length; k += 2) for (const [o, h] of [[bonds[k], bonds[k + 1]], [bonds[k + 1], bonds[k]]]) if (oxygen(o)) f(o, h)
  }
  pairs((o, h) => { if (count[h] === 1) good[o]++ })
  pairs((o, h) => { if (good[o] === 2) mask[o] = mask[h] = 1 })
  return mask
}

/** Marks the atoms of metal pieces: metal atoms joined through bonds between metals, 13 or more together. A single metal centre is not one. */
export function metalMask(bonds: Uint32Array, symbols: string[]): Uint8Array {
  const n = symbols.length, metal = Uint8Array.from(symbols, s => +isMetal(s)), mask = new Uint8Array(n)
  if (!metal.includes(1)) return mask
  const own: number[] = []
  for (let k = 0; k < bonds.length; k += 2) if (metal[bonds[k]] && metal[bonds[k + 1]]) own.push(bonds[k], bonds[k + 1])
  const { of, count } = molecules(n, own), size = new Uint32Array(count)
  for (const m of of) size[m]++
  for (let i = 0; i < n; i++) mask[i] = +(metal[i] === 1 && size[of[i]] >= 13)
  return mask
}
/** The bonds that have at least one end outside the mask. */
export function without(bonds: Uint32Array, mask: Uint8Array): Uint32Array {
  let o = 0
  const out = new Uint32Array(bonds.length)
  for (let k = 0; k < bonds.length; k += 2) if (!mask[bonds[k]] || !mask[bonds[k + 1]]) { out[o++] = bonds[k]; out[o++] = bonds[k + 1] }
  return out.slice(0, o)
}
