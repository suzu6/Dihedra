import { open } from 'node:fs/promises'
import { basename } from 'node:path'
import type { FrameSource } from './core/source.ts'
import type { Progress } from './read/bytes.ts'
import { NeedsTopology, openSource, readTopology, type NamedFile } from './read/open.ts'

/** A file on disk for openSource(). Close it when done. */
export async function nodeFile(path: string): Promise<NamedFile> {
  const h = await open(path), { size } = await h.stat()
  return {
    name: basename(path),
    bytes: {
      size, close: () => h.close(),
      async read(start, end) {
        const b = new Uint8Array(Math.max(0, Math.min(end, size) - start))
        // One call may return less than asked, above all beyond 2 GB.
        for (let at = 0; at < b.length;) {
          const { bytesRead } = await h.read(b, at, Math.min(b.length - at, 1 << 30), start + at)
          if (!bytesRead) return b.slice(0, at)
          at += bytesRead
        }
        return b
      },
    },
  }
}

/** Opens a trajectory on disk. XTC and DCD also need `topology`, a file that names the atoms. */
export async function openFile(path: string, topology?: string, onProgress?: Progress): Promise<FrameSource> {
  const file = await nodeFile(path)
  try {
    if (topology === undefined) return await openSource(file, { onProgress })
    const t = await nodeFile(topology)
    try { return await openSource(file, { topology: await readTopology(t), onProgress }) } finally { await t.bytes.close!() }
  } catch (e) { await file.bytes.close!(); throw e }
}
export { NeedsTopology }
