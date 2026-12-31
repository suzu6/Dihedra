import type { Trajectory } from '../core/types.ts'
import { adsorbed, FLAT, type Adsorbed, type Adsorption, type AdsorptionOptions, type Plan } from '../core/adsorption.ts'
import { cellWidths, invert } from '../core/cell.ts'
import { coveragePlot, densityPlot, heightMap, tiltPlot, trackColor } from '../figure/adsorption.ts'
import { timeAxis } from '../figure/figure.ts'
import { n2, PAPER, type Plot } from '../figure/svg.ts'
import { adsorptionOptions, MAX_TRACKS, newAdsorption, type Spec } from '../spec.ts'
import type { Job, Remote } from '../viewer/remote.ts'

const $ = <T extends Element = HTMLElement>(id: string): T => document.getElementById(id) as unknown as T
const input = (id: string) => $<HTMLInputElement & HTMLSelectElement>(id)
const FS = 13
const JA: [RegExp, string][] = [
  [/more than \d+ atoms/, '構造図に入る原子が多すぎます。拡大するか、水を隠すか、構造を外してください。'],
  [/no surface to find/, '表面を自動では見つけられませんでした。表面の元素を選んでください。'],
  [/Every atom belongs/, 'すべての原子が表面とみなされました。最初のコマで分子が表面と結合しているなら、表面の元素を選んでください。'],
  [/fill the cell/, '表面の原子がセル全体を埋めていて、分子が吸着する面がありません。'],
  [/unit cell/, '吸着の解析にはセルの情報が必要です。このファイルか一部のコマにありません。'],
  [/not flat: (\d+)%/, '表面が平らではありません(面積の $1% が基準の平面から 1 Å 以上ずれています)。この高さ、密度、吸着数、傾きは信頼できません。「最も近い表面原子から」で測ってください。'],
  [/spreads by ([\d.]+) Å/, '基準の層が平均面のまわりに $1 Å 広がっているため、高さも同じ程度に不確かです。「最も近い表面原子から」なら表面の形に沿って測れます。'],
  [/changes its shape/, '計算の途中で表面の形が変わっています。距離は毎コマの形に沿いますが、密度は最初のコマの形で割っています。'],
  [/(\d+) atoms that stick out/, '外側に出ている原子 $1 個も表面とみなしています。吸着した分子なら、表面の元素を選んでください。'],
  [/(\d+) surface atoms stick out/, '基準の層より外側に、表面とみなした原子が $1 個あります。吸着した分子なら、表面の元素を選んでください。'],
]
export const adsorptionMessage = (m: string): string => { for (const [r, s] of JA) { const k = r.exec(m); if (k) return s.replace('$1', k[1] ?? '') } return m }

type Host = {
  spec(): Spec; t(): Trajectory; ask: Remote; go(f: number): void; stop(): void; changed(): void; redraw(): void
  /** Where the time axis starts, in pixels, so that it stands below the other plots. */
  left(): number
  /** Its plots against time appeared or went away. */
  toggled(): void
  /** A surface was found on its own. `side` is the view along it, and `raw` the settings that the file was opened with. */
  found(side: number[], raw: any): void
}

/** The adsorption part of the page: finds the surface, runs the analysis in pieces, and draws its four plots. */
export class AdsorptionView {
  private h: Host
  /** The split into surface and molecules, or the reason why there is none. Undefined until it is known. */
  private split: Plan | Error | undefined
  private calc: Job<Adsorption> | null = null
  private key = ''
  private job = 0
  private busy: Promise<void> = Promise.resolve()
  private shown: Adsorbed | null = null
  private plots: Plot[] = []
  result: Adsorption | Error | undefined

  constructor(h: Host) {
    this.h = h
    const o = () => (h.spec().adsorption ??= newAdsorption())
    const change = () => { this.sync(); void this.refresh() }
    $('ads-elements').addEventListener('change', () => {
      const e = [...document.querySelectorAll<HTMLInputElement>('#ads-elements input:checked')].map(c => c.value)
      Object.assign(o(), { surface: e.length ? { elements: e } : 'auto', track: [] }); delete o().species; change()
    })
    input('ads-species').addEventListener('change', () => { o().species = input('ads-species').value; if (typeof o().axis === 'object') o().axis = 'auto'; change() })
    input('ads-sides').addEventListener('change', () => { o().sides = input('ads-sides').value as AdsorptionOptions['sides']; change() })
    input('ads-height').addEventListener('change', () => { o().height = input('ads-height').value as 'auto'; change() })
    input('ads-axis').addEventListener('change', () => { o().axis = input('ads-axis').value as 'auto'; change() })
    input('ads-cutoff').addEventListener('change', () => { const v = +input('ads-cutoff').value; o().cutoff = v >= 0.5 && v <= 30 ? Math.round(v * 10) / 10 : 'auto'; this.draw(); h.changed() })
    $('ads-auto').onclick = () => { o().cutoff = 'auto'; this.draw(); h.changed() }
    const at = (e: PointerEvent) => { const p = this.plots[0]; if (p) h.go(((e.clientX - $('ads-time').getBoundingClientRect().left - p.box.x) / p.box.w) * (h.t().frames.length - 1)) }
    $('ads-time').addEventListener('pointerdown', e => { h.stop(); $('ads-time').setPointerCapture(e.pointerId); at(e) })
    $('ads-time').addEventListener('pointermove', e => { if (e.buttons) at(e) })
    $('ads-time').addEventListener('pointerup', () => h.changed())
  }

  /** Called for every new file, whose settings are `raw`. Looks for a surface, and starts the analysis when there is one. */
  open(raw: any): void {
    this.calc?.cancel(); this.calc = null; this.job++
    this.key = ''; this.split = undefined; this.result = undefined
    if (this.h.spec().adsorption || !this.h.t().cells[0]) return
    const t = this.h.t()
    this.h.ask.ask('surface', { surface: 'auto' }).then(p => {
      if (t !== this.h.t() || this.h.spec().adsorption) return
      this.split = 'none' in p ? new Error(p.none) : p
      if (!('none' in p)) { this.h.spec().adsorption = newAdsorption(); this.h.found(sideView(t, p), raw) }
      this.sync(); void this.refresh()
    }, () => {})
  }
  moleculeOf(atom: number): number { const p = this.split; return !p || p instanceof Error || !this.h.spec().adsorption ? -1 : p.moleculeOf[atom] }
  isTracked(atom: number): boolean { const m = this.moleculeOf(atom); return m >= 0 && this.h.spec().adsorption!.track.some(a => this.moleculeOf(a) === m) }
  /** Starts or stops following the molecule of an atom. The oldest one makes room. */
  toggle(atom: number): void {
    const o = this.h.spec().adsorption!, m = this.moleculeOf(atom)
    o.track = this.isTracked(atom) ? o.track.filter(a => this.moleculeOf(a) !== m) : [...o.track, atom].slice(-MAX_TRACKS)
    void this.refresh()
  }
  marks(): { atoms: ArrayLike<number>; color: string }[] {
    const p = this.split, o = this.h.spec().adsorption
    if (!o || !p || p instanceof Error) return []
    return o.track.flatMap((a, i) => { const m = p.moleculeOf[a]; return m < 0 ? [] : [{ atoms: p.atoms.subarray(p.start[m], p.start[m + 1]), color: trackColor(PAPER, i) }] })
  }

  /** Runs the analysis again if a choice that it depends on has changed. The cutoff is not one of them. */
  refresh(): Promise<void> {
    const o = this.h.spec().adsorption, k = o ? JSON.stringify({ ...adsorptionOptions(this.h.spec()), cutoff: 0 }) : ''
    if (k === this.key) { this.draw(); return this.busy }
    this.key = k; this.h.redraw()
    const mine = ++this.job
    this.calc?.cancel(); this.calc = null
    if (!o) { this.result = undefined; this.sync(); this.draw(); return (this.busy = Promise.resolve()) }
    return (this.busy = (async () => {
      let next: Adsorption | Error
      try {
        const p = await this.h.ask.ask('surface', { surface: o.surface })
        if (mine !== this.job) return this.busy
        this.split = 'none' in p ? new Error(p.none) : p
        this.sync(); this.h.redraw()
        if ('none' in p) throw this.split
        this.calc = this.h.ask.ask('adsorption', { options: adsorptionOptions(this.h.spec()) }, d => { if (mine === this.job) $('ads-now').textContent = `全コマを計算中 ${Math.round(d * 100)}%` })
        next = await this.calc
      } catch (e) { next = e as Error }
      if (mine !== this.job) return this.busy
      this.calc = null; this.result = next
      this.sync(); this.draw(); this.h.changed()
    })())
  }

  /** Puts the choices into the controls. */
  sync(): void {
    const t = this.h.t(), o = this.h.spec().adsorption, p = this.split
    $('ads').hidden = !t.cells[0] || (!o && t.symbols.length < 30)
    const chosen = o && typeof o.surface === 'object' && 'elements' in o.surface ? o.surface.elements : []
    $('ads-elements').replaceChildren(...[...new Set(t.symbols)].map(e => { const l = document.createElement('label'), c = document.createElement('input'); c.type = 'checkbox'; c.value = e; c.checked = chosen.includes(e); l.append(c, e); return l }))
    const ok = !!o && !!p && !(p instanceof Error)
    // Without a surface this is only an offer, so it goes below the measurements.
    $('ads').classList.toggle('offer', !o)
    for (const e of document.querySelectorAll<HTMLElement>('.ads-ok')) e.hidden = !ok
    if (!ok) return
    input('ads-species').replaceChildren(...p.species.map(s => new Option(`${s.formula} ${s.ids.length}個`, s.formula)))
    input('ads-species').value = o.species ?? p.species[0].formula
    input('ads-sides').value = o.sides
    input('ads-height').value = o.height
    if (typeof o.axis === 'string') input('ads-axis').value = o.axis; else input('ads-axis').selectedIndex = -1
  }

  draw(): void { const before = this.shows(); this.paint(); if (this.shows() !== before) this.h.toggled() }
  private paint(): void {
    const s = this.h.spec(), a = this.result
    this.plots = []; this.shown = null
    const bad = a instanceof Error ? a : !s.adsorption && this.split instanceof Error ? this.split : null
    const notes = bad ? [bad.message] : a && !(a instanceof Error) ? a.notes : []
    $('ads-note').textContent = !s.adsorption && bad ? '表面がある系なら、その元素を選ぶと吸着を調べられます。' : notes.map(adsorptionMessage).join(' ')
    if (bad || !a || a instanceof Error || !s.adsorption) {
      for (const id of ['ads-time', 'ads-density', 'ads-tilt']) $(id).replaceChildren()
      $('ads-now').textContent = ''
      return
    }
    const q = (this.shown = adsorbed(a, s.adsorption.cutoff)), svg = (id: string, w: number, h: number, name: string, body: string) => { $(id).innerHTML = `<svg viewBox="0 0 ${w} ${h}" height="${h}" role="img" aria-label="${name}" font-family="inherit">${body}</svg>` }
    // Hidden while the page shows only the molecule.
    if (!$('ads-time').clientWidth) return
    const W = $('ads-time').clientWidth, x = this.h.left(), w = W - x - 56, ax = timeAxis(s, a.frames)
    this.plots = [heightMap({ x, y: 10, w, h: 200 }, a, q, ax, FS, PAPER, true), coveragePlot({ x, y: 232, w, h: 90 }, a, q, ax, FS, PAPER)]
    svg('ads-time', W, 366, '高さの分布と吸着数の時間変化。クリックでその時刻へ', this.plots.map(p => p.svg).join('') + '<path id="ads-cur" stroke="#101418" stroke-width="1.5"/>')
    const D = $('ads-density').clientWidth, box = { x: 58, y: 14, w: D - 74, h: 150 }
    $('ads-by').textContent = a.method === 'nearest' ? '表面からの距離ごとの密度' : '高さごとの密度'
    svg('ads-density', D, 210, '高さごとの密度', densityPlot(box, a, q, FS, PAPER).svg)
    if (q.tilt) svg('ads-tilt', D, 210, '吸着した分子の傾き', tiltPlot(box, a, q, FS, PAPER).svg)
    else { const p = document.createElement('p'); p.className = 'empty'; p.textContent = a.tilt ? '吸着した分子がないため、傾きは出せません。' : `${a.species} には、はっきりした軸がありません。`; $('ads-tilt').replaceChildren(p) }
    input('ads-cutoff').value = q.cutoff.toFixed(1)
    input('ads-auto').disabled = q.auto
    const how = a.method === 'plane' ? (a.uneven >= 0.01 && a.uneven <= FLAT ? `面積の ${(100 * a.uneven).toFixed(0)}% は基準の平面から 1 Å 以上ずれていて、そこの高さは正確ではありません。` : '') : a.uneven > FLAT ? `この表面は面積の ${(100 * a.uneven).toFixed(0)}% が平面から 1 Å 以上ずれているため、高さの代わりに最も近い表面原子までの距離で測っています。` : '高さの代わりに、最も近い表面原子までの距離で測っています。'
    $('ads-help').textContent = `${how}破線の ${q.cutoff.toFixed(1)} Å より近い分子を「吸着」と数えます${q.auto ? '。この値は密度の1つ目の山が終わる所から自動で決めています' : ''}。平均 ${q.mean.toFixed(1)}${q.error === null ? '' : ` ± ${q.error.toPrecision(2)}`} 個${q.error === null ? '(値の相関が長く、誤差は見積もれません)' : ''}、面 1 nm² あたり ${q.coverage.toPrecision(3)} 個。${a.method === 'nearest' ? '面積はセルの断面積で、段差の分は含みません。' : ''}しきい値を 0.5 Å 動かすと平均は ${q.range.map(v => v.toFixed(1)).join('〜')} 個に変わります。`
    this.cursor()
  }
  /** Whether its plots against time are on the page. */
  shows(): boolean { return !!this.shown }
  /** Moves the time marker. Cheap enough for every frame of playback. */
  cursor(): void {
    const f = this.h.spec().frame, q = this.shown, [p, c] = this.plots
    if (!q || !p) return
    const x = n2(c.x(f * (this.h.spec().time?.perFrame ?? 1)))
    $('ads-cur')?.setAttribute('d', `M${x} ${p.box.y}V${p.box.y + p.box.h}M${x} ${c.box.y}V${c.box.y + c.box.h}`)
    $('ads-now').textContent = `いま ${q.count[f]} 個が吸着`
  }
}

/** Looks along the surface, with its normal pointing up. */
export function sideView(t: Trajectory, p: Plan): number[] {
  const m = t.cells[0]!.m, k = p.surface.axis, v = invert(m), L = cellWidths(m)[k], up = [v[k] * L, v[3 + k] * L, v[6 + k] * L], a = k === 0 ? 1 : 0
  const l = Math.hypot(m[3 * a], m[3 * a + 1], m[3 * a + 2]), r = [m[3 * a] / l, m[3 * a + 1] / l, m[3 * a + 2] / l]
  return [...r, ...up, r[1] * up[2] - r[2] * up[1], r[2] * up[0] - r[0] * up[2], r[0] * up[1] - r[1] * up[0]]
}
