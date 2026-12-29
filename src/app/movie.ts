import type { Cell, Trajectory } from '../core/types.ts'
import type { Frame, FrameSource } from '../core/source.ts'
import type { Opened } from './serve.ts'
import { checkIndex } from '../core/source.ts'
import { Remote } from './remote.ts'
import { BOND_LIMIT, Scene } from '../figure/scene.ts'

/** How much memory loaded frames may take. */
const BUDGET = 600e6

/**
 * The open trajectory. `t` looks like one that is fully in memory, but its frames and cells exist only where they are loaded:
 * the first frame, the one on screen, and those around it. Reading and finding bonds happen in workers.
 */
export class Movie {
  readonly t: Trajectory
  readonly scene: Scene
  readonly length: number
  /** All frames, for analysis. These are read again each time, and not kept. */
  readonly source: FrameSource
  private reader: Remote
  private helpers: Remote[]
  private loading = new Map<number, Promise<void>>()
  private order = new Set<number>([0])
  private bytes = 0
  private shown = 0

  private constructor(reader: Remote, helpers: Remote[], o: Opened, first: { pos: Float32Array; cell: Cell | null }, bonds: Uint32Array) {
    this.reader = reader; this.helpers = helpers; this.length = o.length
    this.t = { n: o.n, symbols: o.symbols, names: o.names, resnames: o.resnames, warnings: o.warnings, frames: new Array(o.length), cells: new Array(o.length) }
    this.t.frames[0] = first.pos; this.t.cells[0] = first.cell
    this.scene = new Scene(this.t, bonds)
    this.scene.keep = Infinity
    this.bytes = this.weight(0)
    const read = async (index: number): Promise<Frame> => { checkIndex(index, o.length); return { index, ...(await reader.ask('frame', { index })) } }
    this.source = { n: o.n, symbols: o.symbols, names: o.names, resnames: o.resnames, warnings: o.warnings, length: o.length, read }
  }
  static async start(reader: Remote, helpers: Remote[], o: Opened): Promise<Movie> {
    await Promise.all(helpers.map(h => h.ask('symbols', { symbols: o.symbols })))
    const { pos, cell } = await reader.ask('frame', { index: 0 })
    return new Movie(reader, helpers, o, { pos, cell }, await bondsOf(helpers, o.n, pos, cell))
  }
  private weight(f: number): number { return this.t.n * 12 + (this.scene.hasBonds(f) ? this.scene.bonds(f).byteLength : 0) }

  has(f: number): boolean { return this.t.frames[f] !== undefined }
  /** Loads a frame with its bonds. */
  load(f: number): Promise<void> {
    if (this.has(f)) { this.order.delete(f); this.order.add(f); return Promise.resolve() }
    let p = this.loading.get(f)
    if (!p) {
      p = (async () => {
        const { pos, cell } = await this.reader.ask('frame', { index: f }), bonds = await bondsOf(this.helpers, this.t.n, pos, cell)
        this.scene.setBonds(f, bonds)
        this.t.frames[f] = pos; this.t.cells[f] = cell
        this.order.add(f); this.bytes += this.weight(f)
        this.trim()
      })().finally(() => this.loading.delete(f))
      this.loading.set(f, p)
    }
    return p
  }
  /** Says which frame is on screen, so that it stays. */
  show(f: number): void { this.shown = f }
  /** Loads the frames that come next in playback, as many at a time as there are helpers. */
  ahead(f: number, step: number): void {
    const room = Math.max(2, Math.min(24, Math.floor(BUDGET / 2 / (this.t.n * 24))))
    for (let k = 1; k <= Math.min(room, this.length - 1) && this.loading.size < this.helpers.length + 1; k++) {
      const g = (f + k * step) % this.length
      if (!this.has(g) && !this.loading.has(g)) this.load(g).catch(() => {})
    }
  }
  /** Lets go of the frames that were used longest ago. */
  private trim(): void {
    for (const f of this.order) {
      if (this.bytes <= BUDGET || this.order.size <= 4) return
      if (f === 0 || f === this.shown) continue
      this.bytes -= this.weight(f)
      this.order.delete(f); this.scene.dropBonds(f)
      delete this.t.frames[f]; delete this.t.cells[f]
    }
  }
}

async function bondsOf(helpers: Remote[], n: number, pos: Float32Array<ArrayBuffer>, cell: Cell | null): Promise<Uint32Array> {
  if (n > BOND_LIMIT) return new Uint32Array()
  const free = helpers.reduce((a, b) => (b.busy < a.busy ? b : a)), copy = pos.slice()
  return free.ask('bonds', { pos: copy, cell }, undefined, [copy.buffer])
}
