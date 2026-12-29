import { WASM } from './kernels.wasm.ts'

type Exports = {
  memory: WebAssembly.Memory
  heap(): number
  bonds(n: number, pos: number, rad: number, m: number, inv: number, o: number, g: number, pbc: number, tol: number, at: number, start: number, fill: number, ord: number, S: number, out: number, room: number): number
  xtc(b: number, bytes: number, out: number, n: number, want: number, min: number, size: number, bits: number, one: number, small: number, scale: number): number
}
let state: Exports | null | undefined
let allowed = true

/**
 * The compiled kernels, or null where WebAssembly is missing, forbidden by the page, or still loading. Callers then run the TypeScript
 * twin, which gives the same result.
 */
export function kernels(): Exports | null {
  if (!allowed) return null
  if (state !== undefined) return state
  state = null
  try {
    const b = Uint8Array.from(atob(WASM), c => c.charCodeAt(0))
    // Some browsers refuse to compile more than 4 KB at once on the main thread. They get it a moment later.
    try { state = new WebAssembly.Instance(new WebAssembly.Module(b)).exports as Exports }
    catch { WebAssembly.instantiate(b).then(r => { state = r.instance.exports as Exports }, () => {}) }
  } catch { /* no WebAssembly */ }
  return state
}
/** Turns the compiled kernels off or on again, to test and time the TypeScript twins. */
export function useKernels(on: boolean): void { allowed = on }

/** Hands out 16-byte aligned space in the memory of the kernels. Everything is reused by the next caller. */
export class Arena {
  private at: number
  private readonly k: Exports
  constructor(k: Exports) { this.k = k; this.at = k.heap() }
  take(bytes: number): number {
    const p = this.at
    this.at = (p + bytes + 15) & ~15
    const more = this.at - this.k.memory.buffer.byteLength
    if (more > 0) this.k.memory.grow(Math.ceil(more / 65536))
    return p
  }
  f32(a: ArrayLike<number>): number { const p = this.take(4 * a.length); new Float32Array(this.k.memory.buffer, p, a.length).set(a); return p }
  f64(a: ArrayLike<number>): number { const p = this.take(8 * a.length); new Float64Array(this.k.memory.buffer, p, a.length).set(a); return p }
  i32(a: ArrayLike<number>): number { const p = this.take(4 * a.length); new Int32Array(this.k.memory.buffer, p, a.length).set(a); return p }
}
