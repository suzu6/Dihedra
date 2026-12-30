import type { Trajectory } from '../core/types.ts'
import type { View } from '../spec.ts'
import { fit } from '../spec.ts'
import { Scene } from '../figure/scene.ts'
import { Renderer } from '../app/renderer.ts'
import { overlaySvg, pickAt, rot, scaleOf, type Line } from '../app/view.ts'

type Options = {
  name: string
  /** Frames per second to choose from, and the one to start with. */
  speeds: number[]; speed: number
  lines?(): Line[]; rings?(): { atoms: ArrayLike<number>; color: string }[]; picked?(): number[]
  time?(frame: number): string
  onPick?(atom: number): void; onFrame?(frame: number): void; onStop?(): void
  /** Called with the pictures per second of the last second of playback. */
  onRate?(perSecond: number): void
}
const still = matchMedia('(prefers-reduced-motion: reduce)')

/** A small 3D player for one trajectory in memory. It draws only while it is on screen, and leaves vertical swipes to the page. */
export class Stage {
  frame = 0
  view!: View
  scene: Scene | null = null
  playing = false
  private o: Options
  private r: Renderer
  private over: SVGSVGElement
  private run: HTMLButtonElement
  private seek: HTMLInputElement
  private now: HTMLOutputElement
  private speed: HTMLSelectElement
  private dirty = true
  private seen = false
  private shownAt = 0
  private count = 0
  private since = 0

  constructor(root: HTMLElement, o: Options) {
    this.o = o
    root.innerHTML = `<div class="view"><canvas tabindex="0" aria-label="${o.name}の3D表示。左右のドラッグで回転"></canvas><svg aria-hidden="true"></svg></div>
<div class="play"><button class="run">再生</button><span class="seek"><input type="range" min="0" value="0" aria-label="${o.name}のコマ"></span><output></output>
<label>速さ <select>${o.speeds.map(s => `<option value="${s}"${s === o.speed ? ' selected' : ''}>${s} コマ/秒</option>`).join('')}</select></label>
<span class="zoom"><button aria-label="縮小">−</button><button aria-label="拡大">+</button></span></div>`
    const q = <T extends Element>(s: string) => root.querySelector(s) as unknown as T, c = q<HTMLCanvasElement>('canvas')
    this.over = q('svg'); this.run = q('.run'); this.seek = q('input'); this.now = q('output'); this.speed = q('select')
    this.r = new Renderer(c)
    this.run.onclick = () => this.play(!this.playing)
    this.seek.oninput = () => { this.play(false); this.go(+this.seek.value) }
    const zoom = (k: number) => { this.view.extent = Math.max(1, Math.min(1e5, this.view.extent * k)); this.redraw(); o.onStop?.() }
    root.querySelectorAll<HTMLButtonElement>('.zoom button').forEach((b, i) => { b.onclick = () => zoom(i ? 1 / 1.25 : 1.25) })
    this.pointer(c, zoom)
    new ResizeObserver(() => this.redraw()).observe(c)
    new IntersectionObserver(es => { this.seen = es.at(-1)!.isIntersecting; this.shownAt = this.since = 0; this.redraw() }).observe(c)
    const tick = (t: number) => { this.tick(t); requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
  }
  open(t: Trajectory, view: View, frame = 0, scene = new Scene(t)): void {
    this.scene = scene; this.view = view
    this.scene.keep = Infinity
    this.r.setScene(this.scene); this.r.depth = fit(t).extent * 2 + 20
    this.seek.max = String(t.frames.length - 1)
    this.go(frame)
  }
  /** Starts on its own, unless the reader asked for less motion. */
  autoplay(): void { if (!still.matches) this.play(true) }
  play(on: boolean): void {
    if (on === this.playing) return
    this.playing = on; this.shownAt = this.since = 0
    this.run.textContent = on ? '停止' : '再生'
    if (!on) this.o.onStop?.()
  }
  go(f: number): void {
    const last = this.scene!.t.frames.length - 1
    this.frame = Math.max(0, Math.min(last, Math.round(f)))
    this.seek.value = String(this.frame)
    this.now.textContent = this.o.time?.(this.frame) ?? `${this.frame + 1} / ${last + 1}`
    this.redraw(); this.o.onFrame?.(this.frame)
  }
  redraw(): void { this.dirty = true }

  private tick(now: number): void {
    if (!this.scene || !this.seen) return
    if (this.playing) {
      const dt = 1000 / +this.speed.value, step = Math.max(1, Math.round(1000 / 60 / dt))
      if (!this.shownAt || now - this.shownAt >= dt * step - 1) {
        if (this.shownAt) this.go((this.frame + step) % this.scene.t.frames.length)
        this.shownAt = now
        if (!this.since) { this.since = now; this.count = 0 } else this.count++
        if (now - this.since >= 1000) { this.o.onRate?.((this.count * 1000) / (now - this.since)); this.since = now; this.count = 0 }
      }
    }
    if (!this.dirty) return
    this.dirty = false
    this.r.draw(this.frame, this.view)
    this.over.innerHTML = overlaySvg(this.r.canvas, this.scene, this.frame, this.view, this.o.lines?.() ?? [], this.o.picked?.() ?? [], this.o.rings?.() ?? [])
  }
  private pointer(c: HTMLCanvasElement, zoom: (k: number) => void): void {
    const at = new Map<number, [number, number]>()
    let moved = 0, multi = false
    c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); if (!at.size) { moved = 0; multi = false } at.set(e.pointerId, [e.offsetX, e.offsetY]); multi ||= at.size > 1 })
    c.addEventListener('pointermove', e => {
      const last = at.get(e.pointerId)
      if (!last || !this.scene) return
      const [dx, dy] = [e.offsetX - last[0], e.offsetY - last[1]], v = this.view
      moved += Math.abs(dx) + Math.abs(dy)
      if (at.size === 2) {
        const o = [...at].find(([id]) => id !== e.pointerId)![1]
        v.extent = Math.max(1, Math.min(1e5, v.extent * (Math.hypot(last[0] - o[0], last[1] - o[1]) / Math.max(1, Math.hypot(e.offsetX - o[0], e.offsetY - o[1])))))
      } else if (e.shiftKey) { const k = scaleOf(c, v); v.center = v.center.map((q, i) => q - (dx / k) * v.rotation[i] + (dy / k) * v.rotation[3 + i]) }
      else if (moved > 4) v.rotation = rot(dx * 0.008, dy * 0.008, v.rotation)
      at.set(e.pointerId, [e.offsetX, e.offsetY])
      this.redraw()
    })
    const up = (e: PointerEvent) => {
      if (!at.delete(e.pointerId) || at.size || !this.scene) return
      if (moved > 4 || multi || e.type !== 'pointerup' || e.button) { if (!this.playing) this.o.onStop?.(); return }
      const i = this.o.onPick ? pickAt(c, this.scene, this.frame, this.view, e.offsetX, e.offsetY) : -1
      if (i >= 0) { this.play(false); this.o.onPick!(i); this.redraw() }
    }
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up)
    // An ordinary wheel scrolls the page. A pinch on a touchpad arrives as a wheel with ctrl.
    c.addEventListener('wheel', e => { if (e.ctrlKey && this.scene) { e.preventDefault(); zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.01)) } }, { passive: false })
    c.addEventListener('keydown', e => {
      const r = { ArrowLeft: [-0.1, 0], ArrowRight: [0.1, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] }[e.key]
      if (r && this.scene) { e.preventDefault(); this.view.rotation = rot(r[0], r[1], this.view.rotation); this.redraw() }
    })
  }
}
