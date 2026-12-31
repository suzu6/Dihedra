import type { Trajectory } from '../core/types.ts'
import { fromTrajectory } from '../core/source.ts'
import { PAPER } from '../figure/svg.ts'
import { backdrop, fit, isHex, normalizeView, type View } from '../spec.ts'
import { gestures } from './gestures.ts'
import { Movie, type PlayableSource } from './movie.ts'
import { Renderer } from './renderer.ts'
import { SHINE, type Drawing, type Light } from './shade.ts'
import { firstView, overlaySvg, pickAt, project, rot } from './view.ts'

export type { Drawing, Light, PlayableSource, View }
/** 2 to 4 atoms, drawn as a dashed chain with its distance (Å), angle or dihedral (°). An empty label shows the value alone. */
export type Line = { atoms: number[]; label?: string; color?: string }
/** Atoms to circle in a colour. */
export type Mark = { atoms: ArrayLike<number>; color?: string }
/** A text at an atom, or in the middle of several, such as the name of a site. A colour adds a dot there. */
export type Label = { atoms: ArrayLike<number>; text: string; color?: string }

/** What can be changed at any time with set(). */
export type Look = {
  /** Any part of the view. The rest stays as it is. */
  view: Partial<View>
  /** Picked atoms, at most 4. They carry numbers, and from two on the value between them. */
  selection: number[]
  lines: Line[]
  marks: Mark[]
  labels: Label[]
  /** Colours such as #ff8800, by element or in the order of the atoms. An atom without one keeps that of its element. */
  colors: Record<string, string> | (string | undefined)[]
  /** Size of every atom relative to the usual one, from 0.1 to 10, for example to make some stand out. null: all as usual. */
  sizes: ArrayLike<number> | null
  /** Surfaces such as orbitals, made by `dihedra/meshes`. null: none. */
  meshes: Drawing | null
  /** From 0, matte, to 1, polished. Default 0.3. Only the view style `soft` has gloss, and light. */
  gloss: number
  light: Light
  bonds: boolean
  /** The edges of the periodic cell. */
  cell: boolean
  /** Frames per second of playback. */
  speed: number
  /** Whether playback starts again after the last frame. */
  loop: boolean
}
export type ViewerOptions = Partial<Look> & {
  /** Clicking atoms selects up to this many, and 0 leaves the selection to you. Default 4. */
  pick?: number
  /** Leaves the wheel and vertical swipes to the page. Zoom is then a pinch, or the wheel with ctrl. */
  pageScroll?: boolean
  /** Describes the picture to screen readers. Default "Molecule". */
  label?: string
}
export type LoadOptions = {
  frame?: number
  /** Where to look from. Default: everything, what is dissolved if there is water around it, and a surface from the side. */
  view?: Partial<View>
  /** Keeps the present view, for another version of the same system. */
  keepView?: boolean
  /**
   * Bonds are guessed from distances: in every frame, or in the first one only. Pairs of atoms, [i, j] or i, j, i, j …, are used as they
   * are, and nothing is searched for.
   */
  bonds?: 'every' | 'first' | ArrayLike<number> | [number, number][]
}
/** What the reader and playback do. Nothing that your own code sets is reported back, so two viewers can follow each other. */
export type ViewerEvents = {
  /** The selection after a click. */
  select: number[]
  /** The atom that was clicked, or -1 for the space between. */
  pick: number
  /** Playback has reached this frame. */
  frame: number
  /** Playback has stopped by itself: at the end, because of a click on an atom, or on an error. */
  stop: void
  /** The view after the reader turned, moved or zoomed it, at most once per picture. */
  view: View
  /** A frame could not be read during playback. */
  error: Error
}

/** The `rotation` of a view that is turned about the vertical axis of the screen first, and about the horizontal one then, in degrees. */
export const direction = (azimuth: number, elevation: number, from?: number[]): number[] => rot((azimuth * Math.PI) / 180, (elevation * Math.PI) / 180, from)

const range = (v: number, lo: number, hi: number, what: string): number => { if (!(v >= lo && v <= hi)) throw new Error(`${what} must be a number from ${lo} to ${hi}.`); return v }

/** A 3D view of a structure or a trajectory that fills `parent`. It brings no buttons and no text, and needs no style sheet. */
export class Viewer {
  private root: HTMLDivElement
  private canvas: HTMLCanvasElement
  private over: SVGSVGElement
  private renderer: Renderer
  private watching: { disconnect(): void }[]
  private movie: Movie | null = null
  private look: Look = { view: {}, selection: [], lines: [], marks: [], labels: [], colors: {}, sizes: null, meshes: null, ...SHINE, bonds: true, cell: false, speed: 10, loop: true }
  private now: View = normalizeView({}, { center: [0, 0, 0], extent: 10 })
  private shown = 0
  private wanted = 0
  private seeking: Promise<void> | null = null
  private opening = 0
  private gone = false
  private on_ = false
  private shownAt = 0
  private stuck = -1
  private raf = 0
  private seen = false
  private dirty = false
  private turned = false
  private most: number
  private listeners = new Map<string, Set<(v: any) => void>>()

  constructor(parent: HTMLElement, { pick = 4, pageScroll = false, label = 'Molecule', ...look }: ViewerOptions = {}) {
    this.most = Math.round(range(pick, 0, 4, 'pick'))
    const doc = parent.ownerDocument
    this.root = doc.createElement('div'); this.canvas = doc.createElement('canvas'); this.over = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
    // Set one by one and not as text, which a strict content security policy forbids.
    const fill = { position: 'absolute', inset: '0', width: '100%', height: '100%', maxWidth: 'none', display: 'block' }
    Object.assign(this.root.style, { position: 'relative', width: '100%', height: '100%', overflow: 'hidden' })
    Object.assign(this.canvas.style, fill, { touchAction: pageScroll ? 'pan-y' : 'none', cursor: 'grab' })
    Object.assign(this.over.style, fill, { pointerEvents: 'none' })
    this.canvas.tabIndex = 0
    this.canvas.setAttribute('role', 'img'); this.canvas.setAttribute('aria-label', label)
    this.over.setAttribute('aria-hidden', 'true')
    this.renderer = new Renderer(this.canvas)
    this.set(look)
    this.root.append(this.canvas, this.over); parent.append(this.root)
    gestures(this.canvas, {
      pageScroll, view: () => (this.movie ? this.now : undefined),
      changed: () => { this.turned = true; this.redraw() },
      tap: (x, y) => this.tap(x, y),
    })
    // The browser may take the GPU away, for example when many pages use it, and give it back later.
    this.canvas.addEventListener('webglcontextlost', e => e.preventDefault())
    this.canvas.addEventListener('webglcontextrestored', () => { if (this.gone) return; this.renderer = new Renderer(this.canvas); this.scene() })
    const size = new ResizeObserver(() => this.redraw()), sight = new IntersectionObserver(es => { this.seen = es.at(-1)!.isIntersecting; this.shownAt = 0; this.wake() })
    size.observe(this.canvas); sight.observe(this.canvas)
    this.watching = [size, sight]
  }

  /**
   * Shows a structure or a trajectory, and selects nothing. Resolves to false when destroy() or another load() came first.
   * The viewer does not close a source, because it may be in use elsewhere.
   */
  async load(data: PlayableSource | Trajectory, { frame = 0, view, keepView = false, bonds = 'every' }: LoadOptions = {}): Promise<boolean> {
    const mine = ++this.opening, s: PlayableSource = 'frames' in data ? fromTrajectory(data) : data
    const pairs = typeof bonds === 'string' ? bonds : Uint32Array.from((bonds as [number, number][]).length && Array.isArray((bonds as [number, number][])[0]) ? (bonds as [number, number][]).flat() : (bonds as ArrayLike<number>))
    if (typeof pairs !== 'string' && (pairs.length % 2 || pairs.some(i => i >= s.n))) throw new Error(`bonds must be pairs of 0-based atom indices below ${s.n}.`)
    const next = await Movie.start(s, { bonds: pairs }), f = Math.round(range(frame, 0, s.length - 1, 'frame'))
    await next.load(f)
    if (mine !== this.opening || this.gone) return false
    const raw = { ...this.look.view, ...view }, whole = fit(next.t)
    this.now = normalizeView(keepView && this.movie ? { ...this.now, ...view } : { ...this.now, ...whole, ...firstView(next.scene, raw), ...raw }, whole)
    this.pause(); this.movie = next; this.shown = this.wanted = f; next.show(f)
    // These name atoms of the system before.
    Object.assign(this.look, { view: {}, selection: [], lines: [], marks: [], labels: [], sizes: null, meshes: null })
    if (Array.isArray(this.look.colors)) this.look.colors = {}
    this.scene()
    return true
  }

  /** Changes how things look. Throws, and changes nothing, when a value cannot be used. */
  set(change: Partial<Look>): void {
    const n = this.movie?.t.n ?? Infinity, next = { ...this.look }
    for (const k of Object.keys(change) as (keyof Look)[]) if (change[k] !== undefined) (next as any)[k] = change[k]
    const atoms = (a: ArrayLike<number>, what: string) => { for (let i = 0; i < a.length; i++) if (!Number.isInteger(a[i]) || a[i] < 0 || a[i] >= n) throw new Error(`${what}: ${a[i]} is not a 0-based atom index${n < Infinity ? ` below ${n}` : ''}.`) }
    if (!this.movie && (next.selection.length || next.lines.length || next.marks.length || next.labels.length || next.sizes || next.meshes)) throw new Error('Load something before you name atoms of it or add to it.')
    atoms(next.selection, 'selection')
    if (next.selection.length > 4) throw new Error('selection can hold 4 atoms. Use marks for more.')
    for (const l of next.lines) { atoms(l.atoms, 'lines'); if (l.atoms.length < 2 || l.atoms.length > 4) throw new Error('lines need 2 to 4 atoms each.') }
    for (const m of next.marks) atoms(m.atoms, 'marks')
    for (const l of next.labels) { atoms(l.atoms, 'labels'); if (!l.atoms.length) throw new Error('labels need at least one atom each.') }
    if (![...Object.values(next.colors), next.light.color].every(c => c === undefined || isHex(c))) throw new Error('colors must be written as #ff8800.')
    if (next.sizes) { if (next.sizes.length !== n) throw new Error(`sizes must have one number for each of the ${n} atoms.`); for (let i = 0; i < n; i++) range(next.sizes[i], 0.1, 10, 'sizes') }
    range(next.gloss, 0, 1, 'gloss')
    for (const k of ['direct', 'ambient'] as const) range(next.light[k] ?? 1, 0, 4, `light.${k}`)
    range(next.speed, 0.1, 1000, 'speed')
    const view = normalizeView({ ...this.now, ...change.view }, this.now), repaint = next.colors !== this.look.colors || next.sizes !== this.look.sizes || next.meshes !== this.look.meshes
    // Copies, so that changing an array later does not change the picture halfway.
    this.look = { ...next, view: this.movie ? this.look.view : { ...this.look.view, ...change.view }, selection: [...next.selection], lines: [...next.lines], marks: [...next.marks], labels: [...next.labels], light: { ...next.light } }
    this.now = view
    this.style()
    if (repaint && this.movie) this.scene(); else this.redraw()
  }

  /** Goes to a frame. Resolves once it is on its way to the screen, or a later wish has replaced it. Rejects if it cannot be read. */
  seek(frame: number): Promise<void> {
    if (!this.movie) return Promise.reject(new Error('Nothing is loaded.'))
    this.wanted = Math.max(0, Math.min(this.movie.length - 1, Math.round(frame) || 0))
    this.shownAt = 0; this.stuck = -1
    if (this.movie.has(this.wanted)) { this.land(this.wanted); return Promise.resolve() }
    // Only the latest wish is kept while a frame is on its way, so dragging a slider does not pile up work.
    return (this.seeking ??= this.chase().finally(() => { this.seeking = null }))
  }
  play(): void {
    if (!this.movie || this.movie.length < 2 || this.on_) return
    this.on_ = true; this.shownAt = 0; this.stuck = -1
    if (!this.look.loop && this.shown === this.movie.length - 1) void this.seek(0).catch(() => {})
    this.wake()
  }
  pause(): void { this.on_ = false }
  /** Shows the whole system, with its surfaces, from the present direction. */
  fit(): void {
    if (!this.movie) return
    const { t, scene } = this.movie, seen = (i: number) => scene.visible(i, this.now)
    Object.assign(this.now, fit(t, scene.t.symbols.some((_, i) => seen(i)) ? seen : undefined, this.shown))
    this.now.extent = Math.max(this.now.extent, this.reach(this.now.center) * 1.03); this.redraw()
  }

  get frame(): number { return this.shown }
  /** Number of frames, 0 while nothing is loaded. */
  get length(): number { return this.movie?.length ?? 0 }
  get playing(): boolean { return this.on_ }
  get selection(): number[] { return [...this.look.selection] }
  /** A copy of the view. Give it to set() of another viewer, or keep it as JSON. */
  get view(): View { return { ...this.now, rotation: [...this.now.rotation], center: [...this.now.center] } }

  /** Calls `f` on every such event. Returns the function that ends it. */
  on<K extends keyof ViewerEvents>(event: K, f: (value: ViewerEvents[K]) => void): () => void {
    const all = this.listeners.get(event) ?? new Set()
    this.listeners.set(event, all.add(f))
    return () => { all.delete(f) }
  }

  /** Where a point in Å is on the picture: CSS pixels from the left and top, and Å towards the reader. */
  project(point: ArrayLike<number>): [number, number, number] { return project(this.canvas, this.now, Array.from(point)) }

  /** The picture as a PNG with lines, marks and numbers: at the resolution on screen, or `width` by `height` pixels. */
  async image(size?: { width: number; height: number }): Promise<Blob> {
    if (!this.movie) throw new Error('Nothing is loaded.')
    const px = size && ([Math.round(range(size.width, 16, 8192, 'width')), Math.round(range(size.height, 16, 8192, 'height'))] as [number, number])
    const { clientWidth: w, clientHeight: h } = px ? { clientWidth: px[0], clientHeight: px[1] } : this.canvas, out = this.canvas.ownerDocument.createElement('canvas'), ctx = out.getContext('2d')!
    // Copied in the same step as drawing, because the browser clears the 3D canvas afterwards.
    const svg = this.over.cloneNode() as SVGSVGElement
    if (px) { this.renderer.draw(this.shown, this.now, px); svg.innerHTML = this.overlay({ clientWidth: w, clientHeight: h }) } else { this.draw(); svg.innerHTML = this.over.innerHTML }
    out.width = this.canvas.width; out.height = this.canvas.height
    ctx.drawImage(this.canvas, 0, 0)
    // Before the browser shows the canvas at that size.
    if (px) this.draw()
    if (svg.firstChild) {
      const img = new Image()
      for (const [k, v] of Object.entries({ width: out.width, height: out.height, viewBox: `0 0 ${w} ${h}`, 'font-family': 'Arial, Helvetica, sans-serif' })) svg.setAttribute(k, String(v))
      svg.removeAttribute('style')
      img.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`
      await img.decode()
      ctx.drawImage(img, 0, 0, out.width, out.height)
    }
    return new Promise((ok, no) => out.toBlob(b => (b ? ok(b) : no(new Error('The browser could not make the picture.'))), 'image/png'))
  }

  /** Removes the view, and gives its memory and its GPU context back. The viewer cannot be used afterwards. */
  destroy(): void {
    if (this.gone) return
    this.gone = true; this.on_ = false; this.movie = null
    cancelAnimationFrame(this.raf)
    for (const w of this.watching) w.disconnect()
    this.listeners.clear(); this.root.remove()
    this.renderer.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  private emit<K extends keyof ViewerEvents>(event: K, value: ViewerEvents[K]): void { for (const f of [...(this.listeners.get(event) ?? [])]) f(value) }
  private stop(): void { if (this.on_) { this.on_ = false; this.emit('stop', undefined) } }
  private redraw(): void { this.dirty = true; this.wake() }
  /** Asks for the next picture. Nothing runs while the view is off screen, or still. */
  private wake(): void { if (!this.raf && !this.gone && this.movie && this.seen && (this.dirty || this.on_)) this.raf = requestAnimationFrame(t => this.tick(t)) }

  /** How far the surfaces reach from a point. */
  private reach([x, y, z]: number[]): number {
    let most = 0
    for (const { positions: p } of this.look.meshes?.meshes ?? []) for (let i = 0; i < p.length; i += 3) most = Math.max(most, (p[i] - x) ** 2 + (p[i + 1] - y) ** 2 + (p[i + 2] - z) ** 2)
    return Math.sqrt(most)
  }
  private style(): void { const { bonds, cell, meshes, gloss, light } = this.look; Object.assign(this.renderer, { bonds, cell, meshes, shine: { gloss, light } }) }
  private scene(): void {
    if (!this.movie) return
    const { scene, t } = this.movie, c = this.look.colors, m = t.cells[0]?.m
    scene.recolor((i, symbol) => (Array.isArray(c) ? c[i] : c[symbol]))
    scene.sizes = this.look.sizes && Float32Array.from(this.look.sizes)
    this.renderer.setScene(scene); this.style()
    const { center, extent } = fit(t)
    this.renderer.depth = Math.max(extent, this.reach(center)) * 2 + 20 + (m ? Math.hypot(...m) : 0)
    this.redraw()
  }
  private async chase(): Promise<void> {
    for (const m = this.movie; m && m === this.movie && !(m.has(this.wanted) && this.shown === this.wanted);) {
      const f = this.wanted
      await m.load(f)
      if (m === this.movie) this.land(f)
    }
  }
  private land(f: number): void { this.shown = f; this.movie!.show(f); void this.movie!.load(f); this.redraw() }

  private tick(now: number): void {
    this.raf = 0
    if (!this.movie) return
    if (this.on_) this.advance(now)
    if (this.turned) { this.turned = false; this.emit('view', this.view) }
    // A listener may have called destroy().
    if (this.movie && this.dirty) this.draw()
    this.wake()
  }
  private advance(now: number): void {
    const m = this.movie!, last = m.length - 1, dt = 1000 / this.look.speed
    if (this.seeking) return
    this.shownAt ||= now
    if (this.shown === last && !this.look.loop) return this.stop()
    // Beyond the 60 pictures per second that a screen shows, playback skips frames. When reading cannot keep up, it slows down and skips none.
    const step = Math.max(1, Math.round(1000 / 60 / dt)), next = this.look.loop ? (this.shown + step) % m.length : Math.min(last, this.shown + step)
    if (!m.has(next)) {
      if (this.stuck !== next) { this.stuck = next; m.load(next).catch(e => { if (m === this.movie && this.on_ && this.stuck === next) { this.emit('error', e as Error); this.stop() } }) }
    } else if (now - this.shownAt >= dt * step - 1) {
      this.shownAt = now; this.wanted = next; this.land(next); this.emit('frame', next)
    }
    if (this.movie === m) m.ahead(this.shown, step)
  }
  private draw(): void {
    this.dirty = false
    if (this.renderer.gl.isContextLost()) return
    this.renderer.draw(this.shown, this.now)
    this.root.style.background = backdrop(this.now).color
    this.over.innerHTML = this.overlay(this.canvas)
  }
  private overlay(size: { clientWidth: number; clientHeight: number }): string {
    const { selection, lines, marks, labels } = this.look, series = PAPER.series, colour = (c: string | undefined, i: number) => c ?? series[i % series.length]
    return overlaySvg(size, this.movie!.scene, this.shown, this.now, lines.map((l, i) => ({ atoms: l.atoms, label: l.label ?? '', color: colour(l.color, i) })), selection, marks.map((m, i) => ({ atoms: m.atoms, color: colour(m.color, i) })), labels)
  }
  private tap(x: number, y: number): void {
    const i = pickAt(this.canvas, this.movie!.scene, this.shown, this.now, x, y), old = this.look.selection
    if (i >= 0 && this.most) {
      this.look.selection = old.includes(i) ? old.filter(a => a !== i) : [...old, i].slice(-this.most)
      this.stop(); this.redraw()
      this.emit('select', this.selection)
    }
    this.emit('pick', i)
  }
}
