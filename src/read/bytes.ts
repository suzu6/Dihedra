/** Random access to the bytes of a file, wherever it lives. */
export type ByteSource = {
  readonly size: number
  /** The bytes from start up to end, cut at the end of the file. The caller may keep them. */
  read(start: number, end: number): Promise<Uint8Array<ArrayBuffer>>
  close?(): Promise<void>
}
export const fromBlob = (b: Blob): ByteSource => ({ size: b.size, read: async (s, e) => new Uint8Array(await b.slice(s, e).arrayBuffer()) })
export const fromBytes = (b: Uint8Array): ByteSource => ({ size: b.length, read: async (s, e) => new Uint8Array(b.subarray(s, e)) })

/**
 * For walking over a file while looking only at headers: small steps are served from one buffered block, and long steps
 * skip the bytes between. get() returns fewer bytes than asked at the end of the file.
 */
export class Skimmer {
  private at = 0
  private buf: Uint8Array = new Uint8Array()
  readonly src: ByteSource
  readonly block: number
  constructor(src: ByteSource, block = 1 << 16) { this.src = src; this.block = block }
  async get(start: number, length: number): Promise<Uint8Array> {
    if (start < this.at || start + length > this.at + this.buf.length) {
      this.buf = await this.src.read(start, Math.min(this.src.size, start + Math.max(length, this.block)))
      this.at = start
    }
    return this.buf.subarray(start - this.at, start - this.at + length)
  }
}

export const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength)
/** Called while a file is being indexed, with a fraction from 0 to 1. */
export type Progress = (done: number) => void
/** Keeps a page responsive during a long loop: yields to the event loop at most every 30 ms. */
export function breather(onProgress?: Progress): (done: number) => Promise<void> {
  let last = performance.now()
  return async done => {
    if (performance.now() - last < 30) return
    onProgress?.(done)
    await new Promise(r => setTimeout(r))
    last = performance.now()
  }
}
