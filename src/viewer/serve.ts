import type { Cell, Measurement } from '../core/types.ts'
import type { Rdf, RdfOptions } from '../core/rdf.ts'
import { AdsorptionAnalyzer, planAdsorption, type Adsorption, type AdsorptionOptions, type Plan } from '../core/adsorption.ts'
import { rdfFrom } from '../core/rdf.ts'
import { findBonds } from '../core/bonds.ts'
import { planProperties, PropertyReader, type PropertyId, type PropertyPlan } from '../core/properties.ts'
import { frames, timing, type FrameSource } from '../core/source.ts'
import { minImage, type MinImage } from '../core/cell.ts'
import { chain, checkAtoms, value } from '../core/measure.ts'
import { fromBlob } from '../read/bytes.ts'
import { arrange, NeedsTopology, openSource, readTopology, type NamedFile } from '../read/open.ts'

/** What the page can ask of the code that reads files. It normally runs in workers, so that the page never waits for it. */
export type Requests = {
  /** One or two files, in any order: a trajectory, and what names its atoms. */
  open: { ask: { files: { name: string; blob: Blob }[] }; answer: Opened | { needsTopology: string }; progress: number }
  frame: { ask: { index: number }; answer: { pos: Float32Array<ArrayBuffer>; cell: Cell | null; time?: number }; progress: never }
  /** What can be followed without choosing atoms. */
  properties: { ask: null; answer: Omit<PropertyPlan, 'body'> & { body: { formula: string; atoms: number; endless: boolean } | null; time: { first: number; perFrame: number } | null }; progress: never }
  /** Every measurement at every frame, and then every property. Progress brings the values found since the last one. */
  series: { ask: { measurements: Measurement[]; properties?: PropertyId[] }; answer: null; progress: { from: number; values: Float64Array[] } }
  rdf: { ask: { pair: [string, string]; opts: RdfOptions }; answer: Rdf; progress: number }
  /** What is surface and what is molecule, decided from the first frame, or the reason why there is no surface. */
  surface: { ask: { surface: AdsorptionOptions['surface'] }; answer: Plan | { none: string }; progress: never }
  adsorption: { ask: { options: AdsorptionOptions }; answer: Adsorption; progress: number }
  symbols: { ask: { symbols: string[] }; answer: null; progress: never }
  bonds: { ask: { pos: Float32Array<ArrayBuffer>; cell: Cell | null }; answer: Uint32Array<ArrayBuffer>; progress: never }
}
export type Opened = Pick<FrameSource, 'n' | 'symbols' | 'names' | 'resnames' | 'length' | 'warnings'> & { files: string[] }
export type Name = keyof Requests
type Message = { id: number; name: Name; ask: any } | { id: number; cancel: true }
export type Port = { postMessage(m: unknown, transfer: Transferable[]): void; onmessage: ((e: MessageEvent) => unknown) | null }

export function serve(port: Port): void {
  let source: FrameSource | null = null, symbols: string[] = []
  const cancelled = new Set<number>()
  const plans = new Map<string, Plan | Error>()
  let follow: PropertyPlan | null = null
  const followed = async (s: FrameSource): Promise<PropertyPlan> => (follow ??= planProperties(s, await s.read(0)))
  const planOf = async (surface: AdsorptionOptions['surface']): Promise<Plan | Error> => {
    const k = JSON.stringify(surface), s = need()
    if (!plans.has(k)) { const f = await s.read(0); try { plans.set(k, planAdsorption(s, f.pos, f.cell, { surface })) } catch (e) { plans.set(k, e as Error) } }
    return plans.get(k)!
  }
  const need = () => { if (!source) throw new Error('No file is open.'); return source }
  const pause = () => new Promise<void>(r => setTimeout(r))
  type Do = { [K in Name]: (ask: Requests[K]['ask'], tell: (p: Requests[K]['progress']) => void, stop: () => boolean) => Promise<[Requests[K]['answer'], Transferable[]?]> }
  const does: Do = {
    async open({ files }, tell) {
      const named: NamedFile[] = files.map(f => ({ name: f.name, bytes: fromBlob(f.blob) }))
      const { main, names } = await arrange(named)
      try {
        const s = await openSource(main, { topology: names && (await readTopology(names)), onProgress: tell })
        await source?.close?.()
        source = s; plans.clear(); follow = null
        const { n, symbols, names: a, resnames, length, warnings } = s
        return [{ n, symbols, names: a, resnames, length, warnings, files: [main.name, ...(names ? [names.name] : [])] }]
      } catch (e) { if (e instanceof NeedsTopology) return [{ needsTopology: main.name }]; throw e }
    },
    async frame({ index }) {
      const { pos, cell, time } = await need().read(index)
      // A file held in memory hands out its own array, which must not be given away.
      const own = pos.slice()
      return [{ pos: own, cell, time }, [own.buffer]]
    },
    async properties() {
      const s = need(), { body: b, ...p } = await followed(s)
      return [{ ...p, body: b && { formula: b.formula, atoms: b.counted, endless: b.endless }, time: await timing(s) }]
    },
    async series({ measurements: ms, properties = [] }, tell, stop) {
      const s = need(), more = properties.length ? new PropertyReader(await followed(s), properties) : null
      for (const m of ms) checkAtoms(m, s.n)
      let from = 0, got: number[][] = [...ms, ...properties].map(() => []), last = performance.now(), cell: Cell | null | undefined, mi: MinImage = () => {}
      const send = () => { if (got[0]?.length) tell({ from, values: got.map(g => Float64Array.from(g)) }); from += got[0]?.length ?? 0; got = got.map(() => []); last = performance.now() }
      for await (const f of frames(s)) {
        if (f.cell !== cell) mi = minImage((cell = f.cell))
        ms.forEach((m, k) => got[k].push(value(chain(f.pos, m.atoms, mi))))
        more?.at(f).forEach((v, k) => got[ms.length + k].push(v))
        // Lets requests for the frame on screen go first.
        if (performance.now() - last > 150) { send(); await pause(); if (stop()) return [null] }
      }
      send()
      return [null]
    },
    async rdf({ pair, opts }, tell, stop) {
      const it = rdfFrom(need(), ...pair, opts)
      for (let last = performance.now(); ;) {
        const r = await it.next()
        if (r.done) return [r.value]
        if (performance.now() - last > 60) { tell(r.value); await pause(); last = performance.now(); if (stop()) throw new Error('Cancelled.') }
      }
    },
    async surface({ surface }) { const p = await planOf(surface); return [p instanceof Error ? { none: p.message } : p] },
    async adsorption({ options }, tell, stop) {
      const s = need(), plan = await planOf(options.surface)
      if (plan instanceof Error) throw plan
      const a = new AdsorptionAnalyzer(s, await s.read(0), s.length, options, plan)
      let last = performance.now()
      for await (const f of frames(s)) {
        a.add(f)
        if (performance.now() - last > 100) { tell((f.index + 1) / s.length); await pause(); last = performance.now(); if (stop()) throw new Error('Cancelled.') }
      }
      return [a.result()]
    },
    async symbols(a) { symbols = a.symbols; return [null] },
    async bonds({ pos, cell }) { const b = findBonds(pos, symbols, cell) as Uint32Array<ArrayBuffer>; return [b, [b.buffer]] },
  }
  port.onmessage = async ({ data }: MessageEvent<Message>) => {
    if ('cancel' in data) { cancelled.add(data.id); return }
    const { id, name, ask } = data
    try {
      const [answer, transfer = []] = await (does[name] as Do[Name])(ask as never, (progress: unknown) => port.postMessage({ id, progress }, []), () => cancelled.has(id))
      port.postMessage({ id, answer }, transfer)
    } catch (e) { port.postMessage({ id, error: (e as Error).message }, []) }
    cancelled.delete(id)
  }
}
