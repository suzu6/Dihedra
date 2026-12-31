import type { Measurement, Trajectory } from './core/types.ts'
import { kindOf } from './core/measure.ts'
import { isProperty, type PropertyId } from './core/properties.ts'
import { ADSORPTION_DEFAULTS, DZ, type AdsorptionOptions } from './core/adsorption.ts'

export type PanelKind = 'structure' | 'timeseries' | 'distribution' | 'fes' | 'rdf' | 'heights' | 'coverage' | 'profile' | 'tilt' | 'properties'
export type View = {
  /** Rows are the screen axes right, up and towards the viewer, in world coordinates. */
  rotation: number[]
  center: number[]
  /** Å from the centre to the nearer edge of the picture. Smaller zooms in. */
  extent: number
  /** Outlined with flat colours, or shaded like solid balls. */
  style: 'flat' | 'soft'
  /** A colour such as #f4f5f6 lets the picture blend into a page. */
  background: 'white' | 'dark' | `#${string}`
  solvent: 'show' | 'thin' | 'hide'
  atomScale: number
  /** Small balls that leave the bonds visible, or balls of the van der Waals radius, which hide them. */
  spheres: 'small' | 'vdw'
  /** Thickness of the bonds, on top of atomScale. 0 hides them. */
  bondScale: number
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
  /** Frames that every mean, distribution, map and g(r) is taken from, counted from 0, `stop` not included. Without it, all of them. */
  average?: { start: number; stop: number }
  /** Numbers that the trajectory gives without choosing atoms, such as its density or an energy in the file. */
  properties?: PropertyId[]
  /** Molecules on a surface. Without it there are no adsorption panels. The averages follow `average`. */
  adsorption?: Omit<AdsorptionOptions, 'start' | 'stop'>
  view: View
  figure: FigureOptions
}

export const PANELS: PanelKind[] = ['structure', 'timeseries', 'distribution', 'fes', 'rdf', 'heights', 'coverage', 'profile', 'tilt', 'properties']
export const ADSORPTION_PANELS: PanelKind[] = ['heights', 'coverage', 'profile', 'tilt']
export const MAX_MEASUREMENTS = 4
export const MAX_TRACKS = 3
export const MAX_PROPERTIES = 6

/** The choices for a surface that nobody has made choices for yet. */
export function newAdsorption(): NonNullable<Spec['adsorption']> { const { start: _, ...a } = ADSORPTION_DEFAULTS; return { ...a, track: [] } }
/** The choices for the adsorption analysis, with the frames that the whole figure averages. */
export const adsorptionOptions = (s: Pick<Spec, 'adsorption' | 'average'>): AdsorptionOptions => ({ ...ADSORPTION_DEFAULTS, ...s.adsorption, start: s.average?.start ?? 0, ...(s.average ? { stop: s.average.stop } : {}) })

const fail = (m: string): never => { throw new Error(m) }
const num = (v: unknown, d: number, lo: number, hi: number, what: string): number =>
  v === undefined ? d : typeof v === 'number' && v >= lo && v <= hi ? v : fail(`${what} must be a number from ${lo} to ${hi}.`)
const pick = <T extends string>(v: unknown, d: T, all: readonly T[], what: string): T =>
  v === undefined ? d : all.includes(v as T) ? (v as T) : fail(`${what} must be one of ${all.join(', ')}.`)
const flag = (v: unknown, d: boolean, what: string): boolean => (v === undefined ? d : typeof v === 'boolean' ? v : fail(`${what} must be true or false.`))
const vec = (v: unknown, d: number[], what: string): number[] =>
  v === undefined ? d : Array.isArray(v) && v.length === d.length && v.every(x => Number.isFinite(x)) ? v.map(Number) : fail(`${what} must be ${d.length} numbers.`)
export const isHex = (v: unknown): v is `#${string}` => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)

/** The view of a spec, with defaults filled in. `auto` is what to show when nothing is said, from fit(). */
export function normalizeView(raw: unknown, auto: { center: number[]; extent: number }): View {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>
  return {
    rotation: vec(v.rotation, [1, 0, 0, 0, 1, 0, 0, 0, 1], 'view.rotation'),
    center: vec(v.center, auto.center, 'view.center'),
    extent: num(v.extent, auto.extent, 0.1, 1e6, 'view.extent'),
    style: pick(v.style, 'flat', ['flat', 'soft'], 'view.style'),
    background: isHex(v.background) ? v.background : v.background === undefined || v.background === 'white' || v.background === 'dark' ? v.background ?? 'white' : fail('view.background must be white, dark or a colour such as #f4f5f6.'),
    solvent: pick(v.solvent, 'thin', ['show', 'thin', 'hide'], 'view.solvent'),
    atomScale: num(v.atomScale, 1, 0.2, 4, 'view.atomScale'),
    spheres: pick(v.spheres, 'small', ['small', 'vdw'], 'view.spheres'),
    bondScale: num(v.bondScale, 1, 0, 4, 'view.bondScale'),
    values: flag(v.values, true, 'view.values'),
  }
}
/** The colour behind the molecule, and whether what is written on it must be light. */
export function backdrop({ background: b }: Pick<View, 'background'>): { color: string; dark: boolean } {
  if (b === 'dark') return { color: '#12161c', dark: true }
  if (b === 'white') return { color: '#ffffff', dark: false }
  const n = parseInt(b.slice(1), 16)
  return { color: b, dark: 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 128 }
}

/** Fills in defaults and refuses values that would fail later. Input is untrusted: it may come from a file or an AI. */
export function normalizeSpec(raw: unknown, t: Trajectory): Spec {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>

  const ms = s.measurements ?? []
  if (!Array.isArray(ms) || ms.length > MAX_MEASUREMENTS) fail(`measurements must be a list of at most ${MAX_MEASUREMENTS}.`)
  const measurements: Measurement[] = ms.map((m: any, i: number) => {
    if (!Array.isArray(m?.atoms) || !m.atoms.every((a: unknown) => Number.isInteger(a) && (a as number) >= 0 && (a as number) < t.n)) fail(`measurements[${i}].atoms must be 0-based atom indices below ${t.n}.`)
    if (new Set(m.atoms).size !== m.atoms.length) fail(`measurements[${i}] uses the same atom twice.`)
    const out = { label: String(m.label ?? `m${i + 1}`).slice(0, 40), atoms: m.atoms.map(Number) }
    kindOf(out)
    return out
  })
  const list = (v: unknown, what: string, ok: (x: any) => boolean, why: string, max = Infinity): any[] => (Array.isArray(v) && v.length <= max && v.every(ok) ? [...new Set(v)] : fail(`${what} must be a list of ${why}.`))
  const F = t.frames.length, whole = (v: unknown, d: number, lo: number, hi: number, what: string) => { const x = num(v, d, lo, hi, what); return Number.isInteger(x) ? x : fail(`${what} must be a whole number.`) }
  let average: Spec['average']
  if (s.average !== undefined && s.average !== null) {
    const start = whole(s.average.start, 0, 0, F - 1, 'average.start')
    average = { start, stop: whole(s.average.stop, F, start + 1, F, 'average.stop') }
    if (s.adsorption?.start !== undefined) fail('Give the averaged frames in average only, and leave out adsorption.start.')
  } else if (s.adsorption?.start !== undefined) average = { start: Math.round(num(s.adsorption.start, 0, 0, F - 1, 'adsorption.start')), stop: F }
  if (average && !average.start && average.stop === F) average = undefined
  if (s.properties !== undefined && (!Array.isArray(s.properties) || s.properties.length > MAX_PROPERTIES || !s.properties.every(isProperty))) fail(`properties must be a list of at most ${MAX_PROPERTIES} of density, volume, rmsd and file:<name>, where the name is one that the file uses, such as file:energy.`)
  let adsorption: Spec['adsorption']
  if (s.adsorption !== undefined && s.adsorption !== null) {
    const a = s.adsorption, D = ADSORPTION_DEFAULTS, S = a.surface ?? 'auto', X = a.axis ?? 'auto'
    const local = (v: unknown, what: string): number[] => { const l = list(v, what, x => Number.isInteger(x) && x >= 0 && x < t.n, 'atom numbers within the molecule, from 0'); return l.length ? l : fail(`${what} is empty.`) }
    adsorption = {
      surface: S === 'auto' ? S : S.elements ? { elements: list(S.elements, 'adsorption.surface.elements', x => t.symbols.includes(x), 'elements in this file') } : S.resnames ? { resnames: list(S.resnames, 'adsorption.surface.resnames', x => !!t.resnames?.includes(x), 'residue names in this file') } : fail('adsorption.surface must be "auto", {"elements": […]} or {"resnames": […]}.'),
      ...(a.species === undefined ? {} : { species: String(a.species) }),
      sides: pick(a.sides, D.sides, ['both', 'top', 'bottom'], 'adsorption.sides'),
      cutoff: a.cutoff === undefined || a.cutoff === 'auto' ? 'auto' : +(Math.round(num(a.cutoff, 5, 0.5, 30, 'adsorption.cutoff') / DZ) * DZ).toFixed(1),
      axis: typeof X === 'object' ? { from: local(X.from, 'adsorption.axis.from'), to: local(X.to, 'adsorption.axis.to') } : pick<'auto' | 'long' | 'normal'>(X, 'auto', ['auto', 'long', 'normal'], 'adsorption.axis'),
      height: pick(a.height, D.height, ['auto', 'plane', 'nearest'], 'adsorption.height'),
      track: list(a.track ?? [], 'adsorption.track', x => Number.isInteger(x) && x >= 0 && x < t.n, `at most ${MAX_TRACKS} atoms`, MAX_TRACKS),
    }
  }
  const f = s.figure ?? {}
  const panels = f.panels ?? (adsorption ? ['structure', ...(measurements.length ? ['timeseries'] : []), ...ADSORPTION_PANELS] : ['structure', 'timeseries', 'distribution', 'fes'])
  if (!Array.isArray(panels) || !panels.every((p: any) => PANELS.includes(p))) fail(`figure.panels may contain ${PANELS.join(', ')}.`)
  const heavy = [...new Set(t.symbols)]
  const pair = f.rdf?.pair ?? (heavy.includes('O') ? ['O', 'O'] : [heavy[0], heavy[0]])
  if (!Array.isArray(pair) || pair.length !== 2 || !pair.every((p: any) => heavy.includes(p))) fail(`figure.rdf.pair must be two of ${heavy.join(', ')}.`)
  return {
    version: 1,
    frame: Math.round(num(s.frame, 0, 0, t.frames.length - 1, 'frame')),
    ...(s.time ? { time: { perFrame: num(s.time.perFrame, 1, 1e-12, 1e12, 'time.perFrame'), unit: String(s.time.unit ?? 'ps').slice(0, 12) } } : {}),
    measurements,
    ...(average ? { average } : {}),
    ...(s.properties ? { properties: [...new Set(s.properties as PropertyId[])] } : {}),
    ...(adsorption ? { adsorption } : {}),
    view: normalizeView(s.view, fit(t)),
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
