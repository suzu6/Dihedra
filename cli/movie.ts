import { Gif, palette } from './gif.ts'
import { render } from './png.ts'
import type { sparse } from './open.ts'
import { buildFigure, Scene, type Figure, type Spec } from '../src/index.ts'

const AUTO_FRAMES = 200, MAX_FRAMES = 2000
/** Pictures the palette is chosen from. More would hardly change it. */
const SAMPLES = 8

/** Reads start:stop[:step] like a Python slice, so stop is not included. Empty parts mean the first and the last frame. */
export function parseRange(text: string, n: number): { start: number; stop: number; step: number } {
  const m = /^(\d*):(\d*)(?::(\d+))?$/.exec(text)
  if (!m) throw new Error(`--frames must be start:stop or start:stop:step, such as 0:100:2, not "${text}".`)
  const start = +(m[1] || 0), stop = m[2] ? +m[2] : n, step = +(m[3] ?? 1)
  if (step < 1 || start >= stop || stop > n) throw new Error(`--frames ${text} does not fit. This file has frames 0 to ${n - 1}, stop is not included and may be up to ${n}, and step is at least 1.`)
  return { start, stop, step }
}
/** The pictures of a GIF. */
export function parseFrames(text: string | undefined, n: number): { frames: number[]; notes: string[] } {
  if (text === undefined) {
    const step = Math.ceil(n / AUTO_FRAMES)
    return { frames: Array.from({ length: Math.ceil(n / step) }, (_, i) => i * step), notes: step > 1 ? [`Shows 1 of every ${step} frames, to keep the file small. Choose others with --frames start:stop:step.`] : [] }
  }
  const { start, stop, step } = parseRange(text, n)
  const frames = Array.from({ length: Math.ceil((stop - start) / step) }, (_, i) => start + i * step)
  if (frames.length > MAX_FRAMES) throw new Error(`--frames ${text} gives ${frames.length} pictures. Use a larger step to stay below ${MAX_FRAMES}.`)
  return { frames, notes: [] }
}

/** The figure at each frame, as an endless GIF. A line in the plots against time marks the frame that the structure shows. */
export async function toGif(t: Awaited<ReturnType<typeof sparse>>, spec: Spec, known: Parameters<typeof buildFigure>[2], frames: number[], fps: number, dpi: number): Promise<{ data: Uint8Array; pixels: number[]; fps: number; fig: Figure; notes: string[] }> {
  const { panels } = spec.figure
  const moves = panels.includes('structure') || (panels.includes('timeseries') && spec.measurements.length) || (panels.includes('properties') && spec.properties?.length) || (known?.adsorption && !(known.adsorption instanceof Error) && (panels.includes('heights') || panels.includes('coverage')))
  if (!moves) throw new Error('Nothing in this figure moves. Add "structure" to figure.panels, "timeseries" with a measurement, or "heights" with adsorption.')
  // What does not depend on the frame is computed once, and only one frame besides the first is held at a time.
  const scene = new Scene(t)
  scene.keep = 1
  const pre = { ...known, scene, cursor: true }
  const draw = async (frame: number) => {
    await t.load(frame)
    const fig = buildFigure(t, { ...spec, frame }, pre), out = { fig, ...(await render(fig, dpi)) }
    t.drop(frame)
    return out
  }

  const some = Array.from({ length: Math.min(SAMPLES, frames.length) }, (_, i) => frames[Math.floor((i * frames.length) / Math.min(SAMPLES, frames.length))])
  // Kept, because drawing is the slow part and these pictures are needed again.
  const drawn = new Map<number, Awaited<ReturnType<typeof draw>>>()
  for (const f of some) drawn.set(f, await draw(f))
  const first = drawn.get(frames[0])!, { width, height } = first.image
  // GIF counts time in hundredths of a second.
  const delay = Math.max(2, Math.round(100 / fps))
  const gif = new Gif(width, height, palette([...drawn.values()].map(d => d.image.pixels)), delay)
  for (const f of frames) gif.add((drawn.get(f) ?? (await draw(f))).image.pixels)
  return { data: gif.end(), pixels: [width, height], fps: +(100 / delay).toFixed(2), fig: first.fig, notes: first.notes }
}
