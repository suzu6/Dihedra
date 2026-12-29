import type { Measurement, Trajectory } from './core/types.ts'
import { kindOf } from './core/measure.ts'

export type PanelKind = 'structure' | 'timeseries' | 'distribution' | 'fes' | 'rdf'
export type View = {
  /** Rows are the screen axes right, up and towards the viewer, in world coordinates. */
  rotation: number[]
  center: number[]
  /** Å from the centre to the nearer edge of the picture. Smaller zooms in. */
  extent: number
  style: 'soft' | 'flat'
  background: 'white' | 'dark'
  solvent: 'show' | 'thin' | 'hide'
  atomScale: number
  /** Write the value at this frame next to the name of each measurement. */
  values: boolean
}
export type FigureOptions = {
  /** Printed width in mm. 85 fits one journal column, 178 fits two. */
  width: number
  /** Font size in pt at the printed width. */
  fontSize: number
  panels: PanelKind[]
  temperature: number
  energyUnit: 'kJ/mol' | 'kcal/mol'
  rdf: { pair: [string, string]; rmax?: number }
}
/** Everything that defines the picture and the figure. The same spec gives the same figure in the browser and in Node. */
export type Spec = {
  version: 1
  frame: number
  /** Time between stored frames. Without it the axis counts frames, because XYZ does not say. */
  time?: { perFrame: number; unit: string }
  measurements: Measurement[]
  view: View
  figure: FigureOptions
}

export const PANELS: PanelKind[] = ['structure', 'timeseries', 'distribution', 'fes', 'rdf']
export const MAX_MEASUREMENTS = 4

/** Fills in defaults and refuses values that would fail later. Input is untrusted: it may come from a file or an AI. */
export function normalizeSpec(raw: unknown, t: Trajectory): Spec {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>
  const fail = (m: string): never => { throw new Error(m) }
  const num = (v: unknown, d: number, lo: number, hi: number, what: string): number =>
    v === undefined ? d : typeof v === 'number' && v >= lo && v <= hi ? v : fail(`${what} must be a number from ${lo} to ${hi}.`)
  const pick = <T extends string>(v: unknown, d: T, all: readonly T[], what: string): T =>
    v === undefined ? d : all.includes(v as T) ? (v as T) : fail(`${what} must be one of ${all.join(', ')}.`)
  const flag = (v: unknown, d: boolean, what: string): boolean => (v === undefined ? d : typeof v === 'boolean' ? v : fail(`${what} must be true or false.`))
  const vec = (v: unknown, d: number[], what: string): number[] =>
    v === undefined ? d : Array.isArray(v) && v.length === d.length && v.every(x => Number.isFinite(x)) ? v.map(Number) : fail(`${what} must be ${d.length} numbers.`)

  const ms = s.measurements ?? []
  if (!Array.isArray(ms) || ms.length > MAX_MEASUREMENTS) fail(`measurements must be a list of at most ${MAX_MEASUREMENTS}.`)
  const measurements: Measurement[] = ms.map((m: any, i: number) => {
    if (!Array.isArray(m?.atoms) || !m.atoms.every((a: unknown) => Number.isInteger(a) && (a as number) >= 0 && (a as number) < t.n)) fail(`measurements[${i}].atoms must be 0-based atom indices below ${t.n}.`)
    if (new Set(m.atoms).size !== m.atoms.length) fail(`measurements[${i}] uses the same atom twice.`)
    const out = { label: String(m.label ?? `m${i + 1}`).slice(0, 40), atoms: m.atoms.map(Number) }
    kindOf(out)
    return out
  })
  const v = s.view ?? {}, f = s.figure ?? {}
  const auto = fit(t)
  const panels = f.panels ?? ['structure', 'timeseries', 'distribution', 'fes']
  if (!Array.isArray(panels) || !panels.every((p: any) => PANELS.includes(p))) fail(`figure.panels may contain ${PANELS.join(', ')}.`)
  const heavy = [...new Set(t.symbols)]
  const pair = f.rdf?.pair ?? (heavy.includes('O') ? ['O', 'O'] : [heavy[0], heavy[0]])
  if (!Array.isArray(pair) || pair.length !== 2 || !pair.every((p: any) => heavy.includes(p))) fail(`figure.rdf.pair must be two of ${heavy.join(', ')}.`)
  return {
    version: 1,
    frame: Math.round(num(s.frame, 0, 0, t.frames.length - 1, 'frame')),
    ...(s.time ? { time: { perFrame: num(s.time.perFrame, 1, 1e-12, 1e12, 'time.perFrame'), unit: String(s.time.unit ?? 'ps').slice(0, 12) } } : {}),
    measurements,
    view: {
      rotation: vec(v.rotation, [1, 0, 0, 0, 1, 0, 0, 0, 1], 'view.rotation'),
      center: vec(v.center, auto.center, 'view.center'),
      extent: num(v.extent, auto.extent, 0.1, 1e6, 'view.extent'),
      style: pick(v.style, 'soft', ['soft', 'flat'], 'view.style'),
      background: pick(v.background, 'white', ['white', 'dark'], 'view.background'),
      solvent: pick(v.solvent, 'thin', ['show', 'thin', 'hide'], 'view.solvent'),
      atomScale: num(v.atomScale, 1, 0.2, 4, 'view.atomScale'),
      values: flag(v.values, true, 'view.values'),
    },
    figure: {
      width: num(f.width, 178, 40, 400, 'figure.width'),
      fontSize: num(f.fontSize, 7, 4, 24, 'figure.fontSize'),
      panels: [...new Set(panels as PanelKind[])],
      temperature: num(f.temperature, 300, 1, 1e5, 'figure.temperature'),
      energyUnit: pick(f.energyUnit, 'kJ/mol', ['kJ/mol', 'kcal/mol'], 'figure.energyUnit'),
      rdf: { pair: pair as [string, string], ...(f.rdf?.rmax === undefined ? {} : { rmax: num(f.rdf.rmax, 10, 0.5, 1000, 'figure.rdf.rmax') }) },
    },
  }
}

/** Centre and extent that show the whole first frame from any angle. */
export function fit(t: Trajectory, only?: (i: number) => boolean, frame = 0): { center: number[]; extent: number } {
  const p = t.frames[frame]
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < t.n; i++) if (!only || only(i)) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[3 * i + k]); hi[k] = Math.max(hi[k], p[3 * i + k]) }
  const center = lo.map((l, k) => (l + hi[k]) / 2)
  let r = 0
  for (let i = 0; i < t.n; i++) if (!only || only(i)) r = Math.max(r, Math.hypot(p[3 * i] - center[0], p[3 * i + 1] - center[1], p[3 * i + 2] - center[2]))
  return { center, extent: r + 1.2 }
}
