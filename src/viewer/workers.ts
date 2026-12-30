import type { PlayableSource } from './movie.ts'
import { NeedsTopology } from '../read/needs.ts'
import { Remote, remoteSource } from './remote.ts'

export { NeedsTopology, type PlayableSource }
export type WorkerOptions = {
  /** Workers that search for bonds, next to the one that reads. Default: up to 4, depending on the computer. */
  helpers?: number
  /** From 0 to 1 while the frames are counted. */
  onProgress?(done: number): void
}
/**
 * Opens files like openFiles(), but reads them and searches for bonds in workers, so that the page never waits.
 * `create` starts one worker from `dihedra/worker`; how to write it depends on the bundler. close() stops the workers.
 */
export async function openInWorkers(files: Iterable<File> | { name: string; blob: Blob }[], create: () => Worker, { helpers = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 2)), onProgress }: WorkerOptions = {}): Promise<PlayableSource> {
  const reader = new Remote(create), others = Array.from({ length: Math.max(1, helpers) }, () => new Remote(create))
  const close = async () => { for (const r of [reader, ...others]) r.close() }
  try {
    const o = await reader.ask('open', { files: [...files].map(f => ('blob' in f ? f : { name: f.name, blob: f })) }, onProgress)
    if ('needsTopology' in o) throw new NeedsTopology(o.needsTopology)
    return { ...(await remoteSource(reader, others, o)), close }
  } catch (e) { await close(); throw e }
}
