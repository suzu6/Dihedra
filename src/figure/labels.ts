import type { Kind, Measurement } from '../core/types.ts'
import { kindOf, unitOf } from '../core/measure.ts'
import type { Box } from './svg.ts'

/** 3.42 Å or −99.7°. Empty when the value is undefined, as for a dihedral of atoms on one line. */
export function formatValue(v: number, k: Kind): string {
  if (!Number.isFinite(v)) return ''
  const s = v.toFixed(k === 'distance' ? 2 : 1)
  return (Number(s) === 0 ? s.replace('-', '') : s.replace('-', '−')) + (k === 'distance' ? ' ' : '') + unitOf(k)
}
/** What stands next to a measurement in the 3D view and in the structure panel. Not escaped. */
export const labelText = (m: Measurement, v: number, values: boolean): string => [m.label, values ? formatValue(v, kindOf(m)) : ''].filter(Boolean).join(' ')

/** The point on screen that a label belongs to: the middle of a distance, the corner of an angle, the central bond of a dihedral. */
export function anchor(q: number[][]): [number, number] {
  if (q.length === 3) return [q[1][0], q[1][1]]
  const [a, b] = q.length === 4 ? [q[1], q[2]] : [q[0], q[1]]
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
}

/** A width that bold text does not exceed in the fonts used here. Measured text would differ between the browser and Node. */
const widthOf = (s: string, size: number): number => {
  let w = 0
  for (const c of s) w += c >= '\u2e80' || /[A-ZMWmw@%]/.test(c) ? 1 : /[\d−]/.test(c) ? 0.65 : /[ .,°:;|il]/.test(c) ? 0.4 : 0.75
  return (w + 0.4) * size
}
export type Placed = { x: number; y: number; size: number; box: Box }
/**
 * Puts centred labels just above their anchors, then moves overlapping ones apart, up and down only, inside the box.
 * The same input always gives the same places. A label whose anchor is outside the box, or that is empty, gives null.
 */
export function placeLabels(ls: { at: [number, number]; text: string }[], b: Box, size: number): (Placed | null)[] {
  const h = size * 1.3
  const all = ls.map(l => {
    const [x, y] = l.at
    if (!l.text || !(x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h)) return null
    const full = widthOf(l.text, size), s = size * Math.min(1, b.w / full), w = Math.min(full, b.w)
    return { x: Math.max(b.x + w / 2, Math.min(b.x + b.w - w / 2, x)), top: y - size * 0.7 - h * 0.8, w, size: s }
  })
  const q = all.filter(l => l !== null).sort((c, d) => c.top - d.top)
  const beside = (i: number, j: number) => Math.abs(q[i].x - q[j].x) >= (q[i].w + q[j].w) / 2
  // Share the shift between both labels first. The two passes after it settle what is left, and the edges of the box.
  for (let n = 0; n < 20; n++) for (let j = 1; j < q.length; j++) for (let i = 0; i < j; i++) {
    const d = q[i].top + h - q[j].top
    if (d > 0 && !beside(i, j)) { q[i].top -= d / 2; q[j].top += d / 2 }
  }
  for (let j = 0; j < q.length; j++) { q[j].top = Math.max(q[j].top, b.y); for (let i = 0; i < j; i++) if (!beside(i, j)) q[j].top = Math.max(q[j].top, q[i].top + h) }
  for (let i = q.length - 1; i >= 0; i--) { q[i].top = Math.min(q[i].top, b.y + b.h - h); for (let j = i + 1; j < q.length; j++) if (!beside(i, j)) q[i].top = Math.min(q[i].top, q[j].top - h) }
  return all.map(l => l && { x: l.x, y: l.top + h * 0.8, size: l.size, box: { x: l.x - l.w / 2, y: l.top, w: l.w, h } })
}
