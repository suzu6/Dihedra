import { NeedsTopology, nodeFile } from '../src/node.ts'
import { ADSORPTION_PANELS, adsorptionOptions } from '../src/spec.ts'
import { adsorption, openSource, propertiesFrom, readTopology, rdfFrom, type FrameSource, type Spec, type Topology, type Trajectory } from '../src/index.ts'

/** Notes that no longer hold once another file says what the atoms are. */
const NAMELESS = /gives atom types but no elements|is called C\./

async function topologyOf(path: string): Promise<Topology> {
  const f = await nodeFile(path)
  try { return await readTopology(f) } finally { await f.bytes.close!() }
}

/** Opens a trajectory, with names from `top` if given. Where the trajectory names its elements itself, both have to agree. */
export async function openTrajectory(path: string, top?: string): Promise<FrameSource> {
  const file = await nodeFile(path)
  try {
    if (top === undefined) return await openSource(file)
    const t = await topologyOf(top)
    let s: FrameSource
    try { s = await openSource(file) } catch (e) {
      if (!(e instanceof NeedsTopology)) throw e
      return await openSource(file, { topology: t })
    }
    if (s.n !== t.n) throw new Error(`${path} has ${s.n} atoms, but ${top} has ${t.n}. They must describe the same system, in the same order.`)
    const own = !s.warnings.some(w => NAMELESS.test(w))
    const i = own ? s.symbols.findIndex((e, k) => e !== t.symbols[k]) : -1
    if (i >= 0) throw new Error(`Atom ${i} is ${s.symbols[i]} in ${path}, but ${t.symbols[i]} in ${top}. The two files list the atoms differently, so their names cannot be combined.`)
    return { ...s, symbols: t.symbols, names: t.names ?? s.names, resnames: t.resnames ?? s.resnames, warnings: [...s.warnings.filter(w => !NAMELESS.test(w)), ...t.warnings] }
  } catch (e) {
    await file.bytes.close!()
    throw e instanceof NeedsTopology ? new Error(`${e.message.replace(/ Open it together with a file/, ' Add --top with a file')}`) : e
  }
}

/** A trajectory of which only some frames are in memory. The figure code looks at the frame it draws and at the first one. */
export async function sparse(s: FrameSource): Promise<Trajectory & { load(i: number): Promise<void>; drop(i: number): void }> {
  const t = { n: s.n, symbols: s.symbols, names: s.names, resnames: s.resnames, warnings: s.warnings, frames: new Array(s.length), cells: new Array(s.length) }
  const load = async (i: number) => { if (!t.frames[i]) { const f = await s.read(i); t.frames[i] = f.pos; t.cells[i] = f.cell } }
  await load(0)
  return { ...t, load, drop: i => { if (i) { delete t.frames[i]; delete t.cells[i] } } }
}

/** The g(r) of a figure, or why it cannot be drawn. */
export async function rdfOf(s: FrameSource, { figure: { rdf }, average }: Spec) {
  const it = rdfFrom(s, ...rdf.pair, { rmax: rdf.rmax, ...average })
  try { for (;;) { const r = await it.next(); if (r.done) return r.value } } catch (e) { return e as Error }
}

/** What the adsorption panels of a figure need, or why there is nothing to show. Undefined when the figure has none. */
export async function adsorptionFor(s: FrameSource, spec: Spec) {
  if (!spec.adsorption || !spec.figure.panels.some(p => ADSORPTION_PANELS.includes(p))) return undefined
  try { return await adsorption(s, adsorptionOptions(spec)) } catch (e) { return e as Error }
}

/** What the panel of properties needs, or why one of them cannot be had. */
export async function propertiesFor(s: FrameSource, { properties, figure }: Spec): Promise<Float64Array[] | Error | undefined> {
  if (!properties?.length || !figure.panels.includes('properties')) return undefined
  try { return await propertiesFrom(s, properties) } catch (e) { return e as Error }
}
