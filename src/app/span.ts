import type { Spec } from '../spec.ts'

const $ = <T extends Element = HTMLElement>(id: string): T => document.getElementById(id) as unknown as T
type Host = {
  spec(): Spec
  length(): number
  /** The interval changed. `settled` is false while a finger or the mouse still moves it. */
  changed(settled: boolean): void
}
const FEWEST = 2

/** The bar above the plots against time, where the averaged frames are chosen. The plots themselves stay free for going to a moment. */
export class Span {
  private h: Host
  private from = 0
  private edge: 'start' | 'stop' | null = null
  constructor(h: Host) {
    this.h = h
    const bar = $('spanbar')
    const frame = (e: PointerEvent) => { const r = bar.getBoundingClientRect(); return Math.max(0, Math.min(h.length() - 1, Math.round(((e.clientX - r.left) / r.width) * (h.length() - 1)))) }
    bar.addEventListener('pointerdown', e => {
      if (h.length() < 2 * FEWEST) return
      const a = h.spec().average, r = bar.getBoundingClientRect(), near = (f: number) => Math.abs(e.clientX - r.left - (f / (h.length() - 1)) * r.width), grip = e.pointerType === 'touch' ? 26 : 12
      this.edge = null
      if (a) { const [s, t] = [near(a.start), near(a.stop - 1)]; if (Math.min(s, t) <= grip) this.edge = s < t ? 'start' : 'stop' }
      this.from = this.edge === 'start' ? a!.stop - 1 : this.edge === 'stop' ? a!.start : frame(e)
      bar.setPointerCapture(e.pointerId)
      e.preventDefault()
    })
    bar.addEventListener('pointermove', e => {
      if (!bar.hasPointerCapture(e.pointerId)) return
      const f = frame(e)
      // A tap that trembles is not a choice.
      if (!this.edge && Math.abs(f - this.from) * bar.clientWidth < 6 * h.length()) return
      this.edge ??= 'stop'
      this.set(Math.min(f, this.from), Math.max(f, this.from), false)
    })
    const end = () => { if (this.edge) { this.edge = null; h.changed(true) } }
    bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end)
    const a = () => h.spec().average ?? { start: 0, stop: h.length() }
    $('spanfrom').onclick = () => { const f = h.spec().frame; this.set(f, a().stop - 1 > f ? a().stop - 1 : h.length() - 1, true) }
    $('spanto').onclick = () => { const f = h.spec().frame; this.set(a().start < f ? a().start : 0, f, true) }
    $('spanall').onclick = () => { delete h.spec().average; this.draw(); h.changed(true) }
  }
  /** Both ends belong to the interval. */
  private set(first: number, last: number, settled: boolean): void {
    const n = this.h.length(), s = this.h.spec()
    first = Math.max(0, Math.min(first, n - FEWEST)); last = Math.min(n - 1, Math.max(last, first + FEWEST - 1))
    if (first === 0 && last === n - 1) delete s.average; else s.average = { start: first, stop: last + 1 }
    this.draw(); this.h.changed(settled)
  }
  /** Puts the bar over the time axis of the plots, which starts at x and is w wide. */
  place(x: number, w: number): void { Object.assign($('spanbar').style, { marginLeft: `${x}px`, width: `${w}px` }) }
  draw(): void {
    const s = this.h.spec(), n = this.h.length(), a = s.average, sel = $('spansel'), per = s.time?.perFrame ?? 1, t = (f: number) => +(f * per).toPrecision(8)
    sel.hidden = !a
    $('spanhint').hidden = !!a
    if (a) { const at = (f: number) => (100 * f) / (n - 1); sel.style.left = `${at(a.start)}%`; sel.style.width = `${at(a.stop - 1) - at(a.start)}%` }
    $('spantext').textContent = a ? `平均に使う区間 ${t(a.start)}〜${t(a.stop - 1)} ${s.time?.unit ?? 'コマ目'} (${a.stop - a.start}コマ)` : `平均に使う区間 全体 (${n}コマ)`
    $<HTMLButtonElement>('spanall').disabled = !a
  }
}
