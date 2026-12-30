import type { Cell } from '../core/types.ts'
import { makeCell } from '../core/cell.ts'

/** Cell from lengths in Å and angles (α, β, γ) in degrees, with a along x and b in the xy plane. null when a length is 0. */
export function fromLengths([a, b, c]: number[], angles: number[]): Cell | null {
  // Exactly 0 for a right angle keeps the cell orthogonal, which has a faster path.
  const [ca, cb, cg] = angles.map(x => (Math.abs(x - 90) < 1e-7 ? 0 : Math.cos((x * Math.PI) / 180)))
  const sg = Math.sqrt(1 - cg * cg), cy = (ca - cb * cg) / sg
  return makeCell([a, 0, 0, b * cg, b * sg, 0, c * cb, c * cy, c * Math.sqrt(Math.max(0, 1 - cb * cb - cy * cy))])
}
