import type { Trajectory } from '../core/types.ts'
import { backdrop, fit, type View } from '../spec.ts'
import type { Scene } from '../figure/scene.ts'
import { chain, value } from '../core/measure.ts'
import { minImage } from '../core/cell.ts'
import { anchor, labelText, placeLabels } from '../figure/labels.ts'
import { esc, n2 } from '../figure/svg.ts'

/** Turns a view by a yaw and a pitch, in radians. */
export function rot(yaw: number, pitch: number, r = [1, 0, 0, 0, 1, 0, 0, 0, 1]): number[] {
  const [c, s, C, S] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)]
  const m = [c, 0, s, S * s, C, -S * c, -C * s, S, C * c]
  const o = [0, 1, 2].flatMap(i => [0, 1, 2].map(j => m[3 * i] * r[j] + m[3 * i + 1] * r[3 + j] + m[3 * i + 2] * r[6 + j]))
  // Re-orthonormalise, or rounding slowly shears the view.
  const n = (a: number[]) => { const l = Math.hypot(...a); return a.map(x => x / l) }
  const x = n(o.slice(0, 3)), d = o[3] * x[0] + o[4] * x[1] + o[5] * x[2]
  const y = n([o[3] - d * x[0], o[4] - d * x[1], o[5] - d * x[2]])
  return [...x, ...y, x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]]
}

type Size = { clientWidth: number; clientHeight: number }
/** Pixels per Å. */
export const scaleOf = (c: Size, v: View): number => Math.min(c.clientWidth, c.clientHeight) / 2 / v.extent
/** Pixels from the left and top, and Å towards the viewer. */
export function project(c: Size, v: View, p: number[]): [number, number, number] {
  const k = scaleOf(c, v), R = v.rotation, q = v.center
  const d = [p[0] - q[0], p[1] - q[1], p[2] - q[2]]
  return [c.clientWidth / 2 + k * (R[0] * d[0] + R[1] * d[1] + R[2] * d[2]), c.clientHeight / 2 - k * (R[3] * d[0] + R[4] * d[1] + R[5] * d[2]), R[6] * d[0] + R[7] * d[1] + R[8] * d[2]]
}
/** The atom in front at a point of the picture, or the nearest within 12 pixels, or −1. */
export function pickAt(c: Size, scene: Scene, frame: number, v: View, x: number, y: number): number {
  const p = scene.t.frames[frame], k = scaleOf(c, v)
  let best = -1, front = -Infinity, near = -1, nd = 12
  for (let i = 0; i < scene.t.n; i++) {
    if (!scene.visible(i, v)) continue
    const q = project(c, v, [p[3 * i], p[3 * i + 1], p[3 * i + 2]]), d = Math.hypot(q[0] - x, q[1] - y), r = scene.radius(i, v) * k
    if (d <= r) { const z = q[2] + Math.sqrt(r * r - d * d) / k; if (z > front) { front = z; best = i } } else if (d - r < nd) { nd = d - r; near = i }
  }
  return best >= 0 ? best : near
}
export type Line = { atoms: number[]; color?: string; label: string }
export type Tag = { atoms: ArrayLike<number>; text: string; color?: string }
/** SVG on top of the 3D picture: measured chains with their values, rings around followed molecules, and numbers on picked atoms. */
export function overlaySvg(c: Size, scene: Scene, frame: number, v: View, lines: Line[], picked: number[], rings: { atoms: ArrayLike<number>; color: string }[], tags: Tag[] = []): string {
  const t: Trajectory = scene.t, p = t.frames[frame], mi = minImage(t.cells[frame]), { dark, color: halo } = backdrop(v), k = scaleOf(c, v)
  const ink = dark ? '#ffffff' : '#101418'
  const at = (i: number) => project(c, v, [p[3 * i], p[3 * i + 1], p[3 * i + 2]])
  const text = (x: number, y: number, s: string, size = 15) => `<text x="${n2(x)}" y="${n2(y)}" text-anchor="middle" font-size="${n2(size)}" font-weight="700" fill="${ink}" stroke="${halo}" stroke-width="5" stroke-linejoin="round" paint-order="stroke">${esc(s)}</text>`
  const ring = (i: number, color: string) => { const q = at(i); return `<circle cx="${n2(q[0])}" cy="${n2(q[1])}" r="${n2(scene.radius(i, v) * k + 4)}" fill="none" stroke="${esc(color)}" stroke-width="3"/>` }
  let s = ''
  for (const m of rings) for (const i of Array.from(m.atoms)) s += ring(i, m.color)
  const labels: { at: [number, number]; text: string }[] = []
  ;[...lines, ...(picked.length > 1 ? [{ atoms: picked, label: '', color: ink }] : [])].forEach((m, i) => {
    const pts = chain(p, m.atoms, mi), q = pts.map(a => project(c, v, a))
    s += `<path d="M${q.map(a => `${n2(a[0])} ${n2(a[1])}`).join('L')}" fill="none" stroke="${esc(m.color ?? `var(--s${i})`)}" stroke-width="4" stroke-linecap="round" stroke-dasharray="9 7" stroke-dashoffset="${i < lines.length ? i * 8 : 0}"/>`
    labels.push({ at: anchor(q), text: labelText(m, value(pts), v.values) })
  })
  for (const { atoms, text, color } of tags) {
    // The middle of the atoms, each taken at its image nearest to the first one.
    const o = 3 * atoms[0], m = [0, 0, 0], d = [0, 0, 0]
    for (let i = 0; i < atoms.length; i++) { for (let x = 0; x < 3; x++) d[x] = p[3 * atoms[i] + x] - p[o + x]; mi(d); for (let x = 0; x < 3; x++) m[x] += d[x] / atoms.length }
    const q = project(c, v, m.map((x, i) => p[o + i] + x))
    if (color) s += `<circle cx="${n2(q[0])}" cy="${n2(q[1])}" r="5" fill="${esc(color)}" stroke="${halo}" stroke-width="1.5"/>`
    labels.push({ at: [q[0], q[1]], text })
  }
  picked.forEach((a, i) => { const q = at(a); s += ring(a, ink) + text(q[0], q[1] + 5, String(i + 1)) })
  const { clientWidth: w, clientHeight: h } = c
  placeLabels(labels, { x: 6, y: 6, w: w - 12, h: h - 12 }, 15).forEach((l, i) => { if (l) s += text(l.x, l.y, labels[i].text, l.size) })
  return s
}

/** The first view of a scene, where `raw` does not say it. A surface is seen from the side, with the normal upwards, as in most papers. */
export function firstView(scene: Scene, raw: { rotation?: unknown; extent?: unknown } = {}): Partial<View> {
  const slab = scene.metal.includes(1)
  return {
    ...(slab && !raw.rotation ? { rotation: rot(0.35, 0.12, [1, 0, 0, 0, 0, 1, 0, -1, 0]) } : {}),
    ...(raw.extent ? {} : fit(scene.t, !slab && scene.water.includes(1) && scene.water.includes(0) ? i => !scene.water[i] : undefined)),
  }
}
