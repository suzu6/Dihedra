/** A small GIF reader, written from the specification and not from the writer, to check what other programs will see. */
export function decode(b: Uint8Array): { w: number; h: number; pictures: Uint8Array[]; delays: number[] } {
  const u16 = (o: number) => b[o] | (b[o + 1] << 8)
  const w = u16(6), h = u16(8), table = b.subarray(13, 13 + 768)
  const pictures: Uint8Array[] = [], delays: number[] = []
  let o = 13 + 768, clear = -1
  let screen = new Uint8Array(w * h * 3)
  const blocks = () => { const out: number[] = []; while (b[o]) { out.push(...b.subarray(o + 1, o + 1 + b[o])); o += b[o] + 1 } o++; return out }
  while (b[o] !== 0x3b) {
    if (b[o] === 0x21) {
      if (b[o + 1] === 0xf9) { clear = b[o + 3] & 1 ? b[o + 6] : -1; delays.push(u16(o + 4)) }
      o += 2; blocks()
      continue
    }
    if (b[o] !== 0x2c) throw new Error(`Unexpected byte ${b[o]} at ${o}`)
    const [x, y, cw, ch] = [u16(o + 1), u16(o + 3), u16(o + 5), u16(o + 7)]
    if (b[o + 10] !== 8) throw new Error('Expected 8-bit symbols')
    o += 11
    const data = blocks(), px: number[] = []
    let dict: number[][] = [], width = 9, prev: number[] | null = null, acc = 0, bits = 0, done = false
    const reset = () => { dict = Array.from({ length: 258 }, (_, i) => [i]); width = 9; prev = null }
    reset()
    for (const v of data) {
      acc |= v << bits; bits += 8
      while (bits >= width && !done) {
        const code = acc & ((1 << width) - 1)
        acc >>>= width; bits -= width
        if (code === 256) { reset(); continue }
        if (code === 257) { done = true; break }
        if (code > dict.length || (code === dict.length && !prev)) throw new Error(`Bad code ${code}`)
        const s: number[] = code < dict.length ? dict[code] : [...prev!, prev![0]]
        for (const c of s) px.push(c)
        if (prev && dict.length < 4096) { dict.push([...prev, s[0]]); if (dict.length === 1 << width && width < 12) width++ }
        prev = s
      }
    }
    if (!done || px.length !== cw * ch) throw new Error(`Picture ${pictures.length} has ${px.length} of ${cw * ch} pixels`)
    screen = screen.slice()
    px.forEach((c, i) => { if (c !== clear) screen.set(table.subarray(3 * c, 3 * c + 3), 3 * ((y + Math.floor(i / cw)) * w + x + (i % cw))) })
    pictures.push(screen)
  }
  return { w, h, pictures, delays }
}
