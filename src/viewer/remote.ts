import type { Cell } from '../core/types.ts'
import type { Name, Opened, Port, Requests } from './serve.ts'
import type { PlayableSource } from './movie.ts'
import { checkIndex } from '../core/source.ts'

type Waiting = { done: (v: any) => void; fail: (e: Error) => void; tell?: (p: any) => void }
export type Job<T> = Promise<T> & { cancel(): void }

/** Sends requests to a worker. Where a page may not start workers, `serve` answers on the page itself, if it is given. */
export class Remote {
  private post: (m: unknown, transfer: Transferable[]) => void = () => {}
  private waiting = new Map<number, Waiting>()
  private next = 0
  private early: [unknown, Transferable[]][] | null = []
  /** Requests that have no answer yet. */
  get busy(): number { return this.waiting.size }
  private worker: Worker | null = null
  private dead: Error | null = null
  constructor(create: () => Worker, serve?: (port: Port) => void) {
    const settle = (post: Remote['post']) => { this.post = post; for (const [m, t] of this.early ?? []) post(m, t); this.early = null }
    const receive = ({ data }: MessageEvent) => {
      const w = this.waiting.get(data.id)
      if (!w) return
      if ('progress' in data) { w.tell?.(data.progress); return }
      this.waiting.delete(data.id)
      if ('error' in data) w.fail(new Error(data.error)); else w.done(data.answer)
    }
    const here = (why: string) => { if (!this.early) return; if (!serve) return this.fail(why); const c = new MessageChannel(); serve(c.port1); c.port2.onmessage = receive; settle((m, t) => c.port2.postMessage(m, t)) }
    try {
      const w = (this.worker = create())
      // The worker says hello once it runs. Until then requests wait, so none is lost if it turns out to be forbidden.
      w.onmessage = e => { if (e.data === 'ready') settle((m, t) => w.postMessage(m, t)); else receive(e) }
      w.onerror = e => { e.preventDefault(); if (this.early) here(`The worker did not start: ${e.message || 'its file was not found, or the page forbids it'}.`); else this.fail('The worker that reads files has stopped.') }
    } catch (e) { here(`The worker did not start: ${(e as Error).message}`) }
  }
  private fail(why: string): void {
    this.dead = new Error(why); this.early = null
    for (const q of this.waiting.values()) q.fail(this.dead)
    this.waiting.clear()
  }
  /** Stops the worker. Requests that are still open fail. */
  close(): void { this.worker?.terminate(); if (!this.dead) this.fail('The source is closed.') }
  ask<K extends Name>(name: K, ask: Requests[K]['ask'], tell?: (p: Requests[K]['progress']) => void, transfer: Transferable[] = []): Job<Requests[K]['answer']> {
    const id = this.next++, send = (m: unknown, t: Transferable[]) => { if (this.early) this.early.push([m, t]); else this.post(m, t) }
    const p = (this.dead ? Promise.reject(this.dead) : new Promise((done, fail) => { this.waiting.set(id, { done, fail, tell }) })) as Job<Requests[K]['answer']>
    if (!this.dead) send({ id, name, ask }, transfer)
    p.cancel = () => send({ id, cancel: true }, [])
    return p
  }
}

/** The file that `reader` has open. Frames come from there, and bonds from whichever of the helpers is least busy. */
export async function remoteSource(reader: Remote, helpers: Remote[], o: Opened): Promise<PlayableSource> {
  await Promise.all(helpers.map(h => h.ask('symbols', { symbols: o.symbols })))
  return {
    n: o.n, symbols: o.symbols, names: o.names, resnames: o.resnames, warnings: o.warnings, length: o.length, lanes: helpers.length,
    async read(index) { checkIndex(index, o.length); return { index, ...(await reader.ask('frame', { index })) } },
    findBonds(pos: Float32Array, cell: Cell | null) {
      const free = helpers.reduce((a, b) => (b.busy < a.busy ? b : a)), copy = Float32Array.from(pos)
      return free.ask('bonds', { pos: copy, cell }, undefined, [copy.buffer])
    },
  }
}
