import type { Cell } from './types.ts'
import { neighbours } from './neighbours.ts'
import { covalentRadius } from './elements.ts'

/** Pairs i<j closer than the sum of covalent radii + tolerance, across periodic boundaries. */
export function findBonds(pos: ArrayLike<number>, symbols: string[], cell: Cell | null, tol = 0.4): Uint32Array {
  const n = symbols.length
  if (n < 2) return new Uint32Array()
  const rad = Float64Array.from(symbols, covalentRadius)
  const near = neighbours(pos, Uint32Array.from({ length: n }, (_, i) => i), cell, 2 * rad.reduce((a, b) => Math.max(a, b), 0) + tol)
  const out: number[] = []
  for (let i = 0; i < n; i++) near(i, (j, r2) => {
    const c = rad[i] + rad[j] + tol
    if (j > i && r2 < c * c && r2 > 0.16) out.push(i, j)
  })
  return Uint32Array.from(out)
}

/** Marks the atoms of water molecules: an O bonded to exactly two H, and nothing else bonded to them. */
export function waterMask(bonds: Uint32Array, symbols: string[]): Uint8Array {
  const nb: number[][] = symbols.map(() => [])
  for (let k = 0; k < bonds.length; k += 2) { nb[bonds[k]].push(bonds[k + 1]); nb[bonds[k + 1]].push(bonds[k]) }
  const mask = new Uint8Array(symbols.length)
  symbols.forEach((s, i) => {
    if (s === 'O' && nb[i].length === 2 && nb[i].every(h => symbols[h] === 'H' && nb[h].length === 1)) for (const a of [i, ...nb[i]]) mask[a] = 1
  })
  return mask
}
