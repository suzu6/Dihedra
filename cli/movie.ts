import { Gif, palette } from './gif.ts'
import { render } from './png.ts'
import { buildFigure, rdf, Scene, series, type Figure, type Spec, type Trajectory } from '../src/index.ts'

const AUTO_FRAMES = 200, MAX_FRAMES = 2000
/** Pictures the palette is chosen from. More would hardly change it. */
const SAMPLES = 8

/** Reads start:stop[:step] like a Python slice, so stop is not included. Empty parts mean the first and the last frame. */
export function parseFrames(text: string | undefined, n: number): { frames: number[]; notes: string[] } {
  if (text === undefined) {
    const step = Math.ceil(n / AUTO_FRAMES)
    return { frames: Array.from({ length: Math.ceil(n / step) }, (_, i) => i * step), notes: step > 1 ? [`Shows 1 of every ${step} frames, to keep the file small. Choose others with --frames start:stop:step.`] : [] }
  }
  const m = /^(\d*):(\d*)(?::(\d+))?$/.exec(text)
  if (!m) throw new Error(`--frames must be start:stop or start:stop:step, such as 0:100:2, not "${text}".`)
  const start = +(m[1] || 0), stop = m[2] ? +m[2] : n, step = +(m[3] ?? 1)
  if (step < 1 || start >= stop || stop > n) throw new Error(`--frames ${text} does not fit. This file has frames 0 to ${n - 1}, stop is not included and may be up to ${n}, and step is at least 1.`)
  const frames = Array.from({ length: Math.ceil((stop - start) / step) }, (_, i) => start + i * step)
  if (frames.length > MAX_FRAMES) throw new Error(`--frames ${text} gives ${frames.length} pictures. Use a larger step to stay below ${MAX_FRAMES}.`)
  return { frames, notes: [] }
}

/** The figure at each frame, as an endless GIF. A line in the time series marks the frame that the structure shows. */
export async function toGif(t: Trajectory, spec: Spec, frames: number[], fps: number, dpi: number, atomLimit: number): Promise<{ data: Uint8Array; pixels: number[]; fps: number; fig: Figure; notes: string[] }> {
  const { rdf: r, panels } = spec.figure
  if (!panels.includes('structure') && !(panels.includes('timeseries') && spec.measurements.length)) throw new Error('Nothing in this figure moves. Add "structure" to figure.panels, or "timeseries" with a measurement.')
  // What does not depend on the frame is computed once. A g(r) that fails is left to the figure, which reports why.
  let gr
  if (panels.includes('rdf')) try { gr = rdf(t, ...r.pair, { rmax: r.rmax }) } catch { /* reported by the figure */ }
  const pre = { scene: new Scene(t), series: spec.measurements.map(m => series(t, m)), rdf: gr, atomLimit, cursor: true }
  const draw = async (frame: number) => { const fig = buildFigure(t, { ...spec, frame }, pre); return { fig, ...(await render(fig, dpi)) } }

  const some = Array.from({ length: Math.min(SAMPLES, frames.length) }, (_, i) => frames[Math.floor((i * frames.length) / Math.min(SAMPLES, frames.length))])
  const pictures: Uint8Array[] = []
  for (const f of some) pictures.push((await draw(f)).image.pixels)
  const first = await draw(frames[0])
  // GIF counts time in hundredths of a second.
  const delay = Math.max(2, Math.round(100 / fps))
  const gif = new Gif(first.image.width, first.image.height, palette(pictures), delay)
  gif.add(first.image.pixels)
  for (const f of frames.slice(1)) gif.add((await draw(f)).image.pixels)
  return { data: gif.end(), pixels: [first.image.width, first.image.height], fps: +(100 / delay).toFixed(2), fig: first.fig, notes: first.notes }
}
