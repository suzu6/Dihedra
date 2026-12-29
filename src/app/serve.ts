import type { Cell, Measurement } from '../core/types.ts'
import type { Rdf, RdfOptions } from '../core/rdf.ts'
import { AdsorptionAnalyzer, planAdsorption, type Adsorption, type AdsorptionOptions, type Plan } from '../core/adsorption.ts'
import { rdfFrom } from '../core/rdf.ts'
import { findBonds } from '../core/bonds.ts'
import { frames, type FrameSource } from '../core/source.ts'
import { minImage, type MinImage } from '../core/cell.ts'
import { chain, checkAtoms, value } from '../core/measure.ts'
import { fromBlob } from '../read/bytes.ts'
import { formatOf, NeedsTopology, openSource, readTopology, type NamedFile } from '../read/open.ts'

/** What the page can ask of the code that reads files. It normally runs in workers, so that the page never waits for it. */
export type Requests = {
  /** One or two files, in any order: a trajectory, and what names its atoms. */
  open: { ask: { files: { name: string; blob: Blob }[] }; answer: Opened | { needsTopology: string }; progress: number }
  frame: { ask: { index: number }; answer: { pos: Float32Array<ArrayBuffer>; cell: Cell | null; time?: number }; progress: never }
  /** Every measurement at every frame. Progress brings the values found since the last one. */
  series: { ask: { measurements: Measurement[] }; answer: null; progress: { from: number; values: Float64Array[] } }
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
type Port = { postMessage(m: unknown, transfer: Transferable[]): void; onmessage: ((e: MessageEvent) => unknown) | null }

export function serve(port: Port): void {
  let source: FrameSource | null = null, symbols: string[] = []
  const cancelled = new Set<number>()
  const plans = new Map<string, Plan | Error>()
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
        source = s; plans.clear()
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
    async series({ measurements: ms }, tell, stop) {
      const s = need()
      for (const m of ms) checkAtoms(m, s.n)
      let from = 0, got: number[][] = ms.map(() => []), last = performance.now(), cell: Cell | null | undefined, mi: MinImage = () => {}
      const send = () => { if (got[0]?.length) tell({ from, values: got.map(g => Float64Array.from(g)) }); from += got[0]?.length ?? 0; got = ms.map(() => []); last = performance.now() }
      for await (const f of frames(s)) {
        if (f.cell !== cell) mi = minImage((cell = f.cell))
        ms.forEach((m, k) => got[k].push(value(chain(f.pos, m.atoms, mi))))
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

/** Decides which of the files is the trajectory. A structure file is one itself, unless the other holds more than it does. */
async function arrange(files: NamedFile[]): Promise<{ main: NamedFile; names?: NamedFile }> {
  if (files.length === 1) return { main: files[0] }
  if (files.length !== 2) throw new Error('Open one file, or a trajectory together with one file that names its atoms.')
  const rank = { xtc: 0, trr: 0, dcd: 0, dump: 1, xyz: 2, vasp: 2, dtrj: 2, pdb: 3, gro: 4, psf: 5, data: 5 }
  const [a, b] = await Promise.all(files.map(async f => rank[await formatOf(f)]))
  const [main, names, lead] = a <= b ? [files[0], files[1], a] : [files[1], files[0], b]
  if (lead > 1) throw new Error(`${main.name} already says what its atoms are. Open it alone.`)
  if (a === b) throw new Error('Both files are trajectories. Open one of them with a file that names its atoms.')
  return { main, names }
}
