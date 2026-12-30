import { serve, type Name, type Requests } from './serve.ts'

type Waiting = { done: (v: any) => void; fail: (e: Error) => void; tell?: (p: any) => void }
export type Job<T> = Promise<T> & { cancel(): void }

/** Sends requests to a worker. Where a page may not start workers, the same code runs on the page itself. */
export class Remote {
  private post: (m: unknown, transfer: Transferable[]) => void = () => {}
  private waiting = new Map<number, Waiting>()
  private next = 0
  private early: [unknown, Transferable[]][] | null = []
  /** Requests that have no answer yet. */
  get busy(): number { return this.waiting.size }
  constructor(url: string) {
    const settle = (post: Remote['post']) => { this.post = post; for (const [m, t] of this.early ?? []) post(m, t); this.early = null }
    const receive = ({ data }: MessageEvent) => {
      const w = this.waiting.get(data.id)
      if (!w) return
      if ('progress' in data) { w.tell?.(data.progress); return }
      this.waiting.delete(data.id)
      if ('error' in data) w.fail(new Error(data.error)); else w.done(data.answer)
    }
    const here = () => { if (!this.early) return; const c = new MessageChannel(); serve(c.port1); c.port2.onmessage = receive; settle((m, t) => c.port2.postMessage(m, t)) }
    try {
      const w = new Worker(url, { type: 'module' })
      // The worker says hello once it runs. Until then requests wait, so none is lost if it turns out to be forbidden.
      w.onmessage = e => { if (e.data === 'ready') settle((m, t) => w.postMessage(m, t)); else receive(e) }
      w.onerror = e => { e.preventDefault(); if (this.early) here(); else { for (const q of this.waiting.values()) q.fail(new Error('The part of the page that reads files has stopped. Reload the page.')); this.waiting.clear() } }
    } catch { here() }
  }
  ask<K extends Name>(name: K, ask: Requests[K]['ask'], tell?: (p: Requests[K]['progress']) => void, transfer: Transferable[] = []): Job<Requests[K]['answer']> {
    const id = this.next++, send = (m: unknown, t: Transferable[]) => { if (this.early) this.early.push([m, t]); else this.post(m, t) }
    const p = new Promise((done, fail) => { this.waiting.set(id, { done, fail, tell }) }) as Job<Requests[K]['answer']>
    send({ id, name, ask }, transfer)
    p.cancel = () => send({ id, cancel: true }, [])
    return p
  }
}
