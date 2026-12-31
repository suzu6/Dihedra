import type { View } from '../spec.ts'
import { rot, scaleOf } from './view.ts'

export type Gestures = {
  /** The view to change in place, or undefined while there is nothing to turn. */
  view(): View | undefined
  /** After each change of the view. */
  changed(): void
  /** After a drag, a wheel step or a key. */
  done?(): void
  /** A click or a tap that did not turn into a drag, in pixels from the left and top. */
  tap?(x: number, y: number): void
  /** Leaves the ordinary wheel to the page. A pinch on a touchpad arrives as a wheel with ctrl, and still zooms. */
  pageScroll?: boolean
}
export const zoomTo = (x: number): number => Math.max(0.5, Math.min(1e5, x))

/** Drag to turn, shift or the right button or two fingers to move, wheel or pinch to zoom, arrow keys to turn. */
export function gestures(c: HTMLCanvasElement, g: Gestures): void {
  const at = new Map<number, [number, number]>()
  let moved = 0, multi = false
  const pan = (v: View, dx: number, dy: number) => { const k = scaleOf(c, v); v.center = v.center.map((q, i) => q - (dx / k) * v.rotation[i] + (dy / k) * v.rotation[3 + i]) }
  c.addEventListener('pointerdown', e => {
    c.setPointerCapture(e.pointerId)
    if (!at.size) { moved = 0; multi = false }
    at.set(e.pointerId, [e.offsetX, e.offsetY])
    multi ||= at.size > 1
  })
  c.addEventListener('pointermove', e => {
    const last = at.get(e.pointerId), v = g.view()
    if (!last || !v) return
    const [dx, dy] = [e.offsetX - last[0], e.offsetY - last[1]]
    moved += Math.abs(dx) + Math.abs(dy)
    if (at.size === 2) {
      const o = [...at].find(([id]) => id !== e.pointerId)![1]
      v.extent = zoomTo(v.extent * (Math.hypot(last[0] - o[0], last[1] - o[1]) / Math.max(1, Math.hypot(e.offsetX - o[0], e.offsetY - o[1]))))
      pan(v, dx / 2, dy / 2)
    } else if (e.shiftKey || e.buttons & 2) pan(v, dx, dy)
    else if (moved > 4) v.rotation = rot(dx * 0.008, dy * 0.008, v.rotation)
    at.set(e.pointerId, [e.offsetX, e.offsetY])
    g.changed()
  })
  const up = (e: PointerEvent) => {
    if (!at.delete(e.pointerId) || at.size || !g.view()) return
    if (moved <= 4 && !multi && e.type === 'pointerup' && e.button === 0) g.tap?.(e.offsetX, e.offsetY)
    else g.done?.()
  }
  c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up)
  c.addEventListener('contextmenu', e => e.preventDefault())
  c.addEventListener('wheel', e => {
    const v = g.view()
    if (!v || (g.pageScroll && !e.ctrlKey)) return
    e.preventDefault()
    v.extent = zoomTo(v.extent * Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * (g.pageScroll ? 0.01 : 0.003)))
    g.changed(); g.done?.()
  }, { passive: false })
  c.addEventListener('keydown', e => {
    const r = { ArrowLeft: [-0.1, 0], ArrowRight: [0.1, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] }[e.key], v = g.view()
    if (!r || !v) return
    e.preventDefault()
    v.rotation = rot(r[0], r[1], v.rotation)
    g.changed(); g.done?.()
  })
}
