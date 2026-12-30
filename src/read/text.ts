import type { ByteSource } from './bytes.ts'

const utf8 = new TextDecoder()
export const decode = (b: Uint8Array): string => utf8.decode(b)

/** Walks over the lines of a text file without holding it. Finding a line end is all it does, so skipping is fast. */
export class Lines {
  /** Position in the file of the next line. */
  at = 0
  private base = 0
  private buf: Uint8Array = new Uint8Array()
  readonly src: ByteSource
  constructor(src: ByteSource, at = 0) { this.src = src; this.at = this.base = at }
  /** End of the line that starts at `at`, including its newline. Loads more of the file when needed. */
  private async more(): Promise<number> {
    for (let size = 4 << 20; ; size *= 2) {
      this.base = this.at
      this.buf = await this.src.read(this.at, Math.min(this.src.size, this.at + size))
      const e = this.buf.indexOf(10)
      if (e >= 0) return this.base + e + 1
      if (this.base + this.buf.length >= this.src.size) return this.src.size
    }
  }
  /** The next line without its newline, or null at the end of the file. */
  async line(): Promise<string | null> {
    if (this.at >= this.src.size) return null
    const from = this.at, e = this.buf.indexOf(10, from - this.base), end = e >= 0 && from >= this.base ? this.base + e + 1 : await this.more()
    this.at = end
    return decode(this.buf.subarray(from - this.base, end - this.base)).replace(/\r?\n$/, '')
  }
  /** Skips n lines. False when the file ends before them. A last line without a newline counts. */
  async skip(n: number): Promise<boolean> {
    for (let i = 0; i < n; i++) {
      if (this.at >= this.src.size) return false
      const e = this.buf.indexOf(10, this.at - this.base)
      this.at = e >= 0 ? this.base + e + 1 : await this.more()
    }
    return true
  }
}

/** Reads numbers and words from bytes, one after another, without making strings. */
export class Tokens {
  p = 0
  readonly b: Uint8Array
  constructor(b: Uint8Array, p = 0) { this.b = b; this.p = p }
  private space(): void { const b = this.b; while (b[this.p] <= 32 && b[this.p] !== 10) this.p++ }
  /** To the start of the next line. */
  nextLine(): void { const e = this.b.indexOf(10, this.p); this.p = e < 0 ? this.b.length : e + 1 }
  skip(): void { this.space(); const b = this.b; while (b[this.p] > 32) this.p++ }
  word(): string { this.space(); const s = this.p; this.skip(); return decode(this.b.subarray(s, this.p)) }
  /** NaN when the next word is not a decimal number or the line has ended. */
  number(): number {
    this.space()
    const b = this.b
    let p = this.p, sign = 1, v = 0, exp = 0
    if (b[p] === 45) { sign = -1; p++ } else if (b[p] === 43) p++
    const d0 = p
    while (b[p] >= 48 && b[p] <= 57) v = v * 10 + b[p++] - 48
    let digits = p - d0
    if (b[p] === 46) { const q = ++p; while (b[p] >= 48 && b[p] <= 57) v = v * 10 + b[p++] - 48; exp = q - p; digits += p - q }
    if (digits && (b[p] | 32) === 101) {
      let es = 1, ev = 0
      p++
      if (b[p] === 45) { es = -1; p++ } else if (b[p] === 43) p++
      const e0 = p
      while (b[p] >= 48 && b[p] <= 57) ev = ev * 10 + b[p++] - 48
      if (p === e0) digits = 0
      exp += es * ev
    }
    const ok = digits > 0 && !(b[p] > 32)
    while (b[p] > 32) p++
    this.p = p
    return ok ? sign * (exp ? (exp < 0 ? v / 10 ** -exp : v * 10 ** exp) : v) : NaN
  }
}
