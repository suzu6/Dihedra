import type { Measurement } from '../core/types.ts'
import { backdrop, type View } from '../spec.ts'
import { fogPerAngstrom, INK, TONE, type Scene } from './scene.ts'
import { chain, value } from '../core/measure.ts'
import { minImage } from '../core/cell.ts'
import { anchor, labelText, placeLabels } from './labels.ts'
import { esc, n2, type Box, type Theme } from './svg.ts'

const SVG_LIMIT = 6000
const hex = (c: string) => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16))
/** Mixes a colour towards another. */
export const mix = (c: string, to: string, f: number): string => {
  const [a, b] = [hex(c), hex(to)]
  return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * f).toString(16).padStart(2, '0')).join('')
}

/** Atoms to circle in a colour. */
export type Mark = { atoms: number[]; color: string }

/** The outline as rings that take turns in the order from back to front: the part of its width that each reaches, and Å behind the rim. */
const RINGS = [1, 0.5].map(to => ({ to, behind: INK.near + (INK.far - INK.near) * (to - 0.25) ** 2 }))
/** The part of a stick that is in shadow, from -1 to 1 across it, or null. `d` is its direction right, up and towards the reader. */
function shadow(d: number[]): [number, number] | null {
  const l = Math.hypot(d[0], d[1]) || 1, [x, y] = [d[0] / l, d[1] / l], tilt = d[2] / Math.hypot(...d), N = 40
  let lo = Infinity, hi = -Infinity
  for (let i = 0; i <= N; i++) {
    const s = (2 * i) / N - 1, c = Math.sqrt(1 - s * s) * tilt
    if (Math.hypot(-s * y - c * x - TONE.x, s * x - c * y - TONE.y) > TONE.r) { lo = Math.min(lo, s); hi = Math.max(hi, s) }
  }
  return hi > lo ? [lo, hi] : null
}

/** The 3D view as pure vector graphics, drawn back to front. Needs no GPU, so Node makes the same picture. */
export function snapshot(sc: Scene, frame: number, v: View, ms: Measurement[], b: Box, fs: number, th: Theme, marks: Mark[] = [], limit = SVG_LIMIT): string {
  const p = sc.t.frames[frame], R = v.rotation, c = v.center
  const k = Math.min(b.w, b.h) / 2 / v.extent
  const [cx, cy] = [b.x + b.w / 2, b.y + b.h / 2]
  const proj = (x: number, y: number, z: number) => {
    const [dx, dy, dz] = [x - c[0], y - c[1], z - c[2]]
    return [cx + k * (R[0] * dx + R[1] * dy + R[2] * dz), cy - k * (R[3] * dx + R[4] * dy + R[5] * dz), R[6] * dx + R[7] * dy + R[8] * dz]
  }
  const inside = (q: number[], m: number) => q[0] > b.x - m && q[0] < b.x + b.w + m && q[1] > b.y - m && q[1] < b.y + b.h + m
  const { dark, color: bg } = backdrop(v), edge = dark ? '#05070a' : '#20242a'
  const items: [number, string][] = []
  const grads = new Map<string, string>()
  const flat = v.style === 'flat', lw = n2(Math.min(0.5, k * 0.04)), most = INK.most * Math.min(b.w, b.h)
  const ink = (r: number) => { const R = Math.max(r, INK.least) * k; return Math.min(most, INK.width * R * Math.min(1, R / (INK.small * most))) }
  let drawn = 0
  // Fading in seven steps keeps the number of gradients small.
  const fog = fogPerAngstrom(sc.t.n, v)
  const fade = (col: string, z: number) => mix(col, bg, Math.round(Math.max(0, Math.min(0.7, -z * fog)) * 10) / 10)
  const rim = (z: number) => fade(edge, flat ? z * INK.fade : z)
  for (let i = 0; i < sc.t.n; i++) {
    if (!sc.visible(i, v)) continue
    const q = proj(p[3 * i], p[3 * i + 1], p[3 * i + 2]), r = sc.radius(i, v) * k
    if (!inside(q, r)) continue
    if (++drawn > limit) throw new Error(`The structure panel shows more than ${limit} atoms. Zoom in or hide the water to keep the figure usable.`)
    const col = fade(sc.colors[i], q[2])
    const id = grads.get(col) ?? grads.set(col, `g${col.slice(1)}`).get(col)!
    const at = `<circle cx="${n2(q[0])}" cy="${n2(q[1])}" r="`
    // Balls take their turn by their centres, but what an outline has to stand out from is the surface in front of a centre.
    if (flat) for (const o of RINGS) items.push([q[2] - o.behind - r / k / 2, `${at}${n2(r + o.to * ink(r / k))}" fill="${rim(q[2])}"/>`])
    items.push([q[2], `${at}${n2(r)}" fill="url(#${id})"${flat ? '' : ` stroke="${rim(q[2])}" stroke-width="${lw}"`}/>`])
  }
  const h = sc.halfBonds(frame, v)
  for (let o = 0; o < h.length; o += 7) {
    const i = h[o], rb = sc.bondRadius(i, v), ra = sc.radius(i, v)
    if (!rb) continue
    const d = [h[o + 4] - h[o + 1], h[o + 5] - h[o + 2], h[o + 6] - h[o + 3]]
    const len = Math.hypot(...d), s = Math.sqrt(Math.max(0, ra * ra - rb * rb)) / len
    if (s >= 1) continue
    // Start where the stick leaves the ball, so the depth order of the two is right from every side.
    const a = proj(h[o + 1] + d[0] * s, h[o + 2] + d[1] * s, h[o + 3] + d[2] * s), e = proj(h[o + 4], h[o + 5], h[o + 6])
    if (!inside(a, 0) && !inside(e, 0)) continue
    const l = `x1="${n2(a[0])}" y1="${n2(a[1])}" x2="${n2(e[0])}" y2="${n2(e[1])}"`, w = 2 * rb * k, z = (a[2] + e[2]) / 2, col = fade(sc.colors[i], z)
    if (flat) {
      for (const o of RINGS) items.push([z - o.behind, `<line ${l} stroke="${rim(z)}" stroke-width="${n2(w + 2 * o.to * ink(rb))}"/>`])
      const D = [e[0] - a[0], a[1] - e[1], (e[2] - a[2]) * k], dark = shadow(D), across = Math.hypot(D[0], D[1])
      let band = ''
      if (dark && across > 0.01) {
        const m = ((dark[0] + dark[1]) / 2) * rb * k, [x, y] = [(-D[1] / across) * m, (-D[0] / across) * m]
        band = `<line x1="${n2(a[0] + x)}" y1="${n2(a[1] + y)}" x2="${n2(e[0] + x)}" y2="${n2(e[1] + y)}" stroke="${mix(col, '#000000', TONE.dark)}" stroke-width="${n2((dark[1] - dark[0]) * rb * k)}"/>`
      }
      items.push([z, `<line ${l} stroke="${col}" stroke-width="${n2(w)}"/>${band}`])
      continue
    }
    items.push([z, `<line ${l} stroke="${rim(z)}" stroke-width="${n2(w + 2 * +lw)}"/><line ${l} stroke="${mix(col, '#000000', 0.12)}" stroke-width="${n2(w)}"/><line ${l} stroke="${mix(col, '#ffffff', 0.45)}" stroke-width="${n2(w * 0.3)}"/>`])
  }
  items.sort((x, y) => x[0] - y[0])
  const defs = [...grads].map(([col, id]) => flat
    ? `<radialGradient id="${id}" cx="${n2(0.5 + TONE.x / 2)}" cy="${n2(0.5 - TONE.y / 2)}" r="${TONE.r / 2}"><stop offset=".985" stop-color="${col}"/><stop offset="1" stop-color="${mix(col, '#000000', TONE.dark)}"/></radialGradient>`
    : `<radialGradient id="${id}" cx=".36" cy=".32" r=".75"><stop offset="0" stop-color="${mix(col, '#ffffff', 0.75)}"/><stop offset=".35" stop-color="${col}"/><stop offset="1" stop-color="${mix(col, '#000000', 0.42)}"/></radialGradient>`).join('')
  let over = ''
  for (const m of marks) for (const i of m.atoms) { const q = proj(p[3 * i], p[3 * i + 1], p[3 * i + 2]); over += `<circle cx="${n2(q[0])}" cy="${n2(q[1])}" r="${n2(Math.max(fs * 0.3, sc.radius(i, v) * k) + fs * 0.12)}" fill="none" stroke="${m.color}" stroke-width="${n2(fs * 0.22)}"/>` }
  const labels = ms.map((m, j) => {
    const c3 = chain(p, m.atoms, minImage(sc.t.cells[frame])), q = c3.map(a => proj(a[0], a[1], a[2]))
    over += `<path d="M${q.map(a => `${n2(a[0])} ${n2(a[1])}`).join('L')}" fill="none" stroke="${th.series[j]}" stroke-width="${n2(fs * 0.22)}" stroke-dasharray="${n2(fs * 0.5)} ${n2(fs * 0.35)}" stroke-dashoffset="${n2(j * fs * 0.42)}" stroke-linecap="round"/>`
    return { at: anchor(q), text: labelText(m, value(c3), v.values) }
  })
  // Labels come after all lines, so no line crosses a number.
  placeLabels(labels, b, fs * 1.15).forEach((l, j) => {
    if (l) over += `<text x="${n2(l.x)}" y="${n2(l.y)}" text-anchor="middle" font-size="${n2(l.size)}" font-weight="700" fill="${dark ? '#ffffff' : th.ink}" stroke="${bg}" stroke-width="${n2(fs * 0.4)}" stroke-linejoin="round" paint-order="stroke">${esc(labels[j].text)}</text>`
  })
  return `<defs><clipPath id="clip"><rect x="${n2(b.x)}" y="${n2(b.y)}" width="${n2(b.w)}" height="${n2(b.h)}"/></clipPath>${defs}</defs><g clip-path="url(#clip)">` +
    (dark ? `<rect x="${n2(b.x)}" y="${n2(b.y)}" width="${n2(b.w)}" height="${n2(b.h)}" fill="${bg}"/>` : '') + items.map(i => i[1]).join('') + over + '</g>'
}
