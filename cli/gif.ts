/** Colours are grouped by their upper 5 bits per channel for choosing the palette. */
const key = (p: Uint8Array, o: number): number => ((p[o] >> 3) << 10) | ((p[o + 1] >> 3) << 5) | (p[o + 2] >> 3)

/** Chooses up to `size` colours for RGBA pictures by median cut, and maps every 15-bit colour to its nearest one. */
export function palette(pictures: Uint8Array[], size = 255): { rgb: Uint8Array; map: Uint8Array } {
  const n = new Float64Array(32768), sum = new Float64Array(32768 * 3)
  for (const p of pictures) for (let o = 0; o < p.length; o += 4) { const k = key(p, o); n[k]++; sum[3 * k] += p[o]; sum[3 * k + 1] += p[o + 1]; sum[3 * k + 2] += p[o + 2] }
  const mean = (k: number, c: number) => sum[3 * k + c] / n[k]
  // Square roots keep the white background from taking the whole palette.
  const weight = n.map(Math.sqrt)
  type Bin = { ks: number[]; axis: number; score: number }
  const bin = (ks: number[]): Bin => {
    let axis = 0, best = -1, w = 0
    for (const k of ks) w += weight[k]
    for (let c = 0; c < 3; c++) {
      let m = 0, v = 0
      for (const k of ks) m += mean(k, c) * weight[k] / w
      for (const k of ks) v += (mean(k, c) - m) ** 2 * weight[k]
      if (v > best) { best = v; axis = c }
    }
    return { ks, axis, score: ks.length > 1 ? best : -1 }
  }
  const bins = [bin([...n.keys()].filter(k => n[k]))]
  while (bins.length < size) {
    let at = 0
    bins.forEach((b, i) => { if (b.score > bins[at].score) at = i })
    const { ks, axis, score } = bins[at]
    if (score < 0) break
    ks.sort((a, b) => mean(a, axis) - mean(b, axis) || a - b)
    const half = ks.reduce((s, k) => s + weight[k], 0) / 2
    let cut = 0
    for (let s = 0; cut < ks.length - 1 && (cut === 0 || s + weight[ks[cut]] <= half); cut++) s += weight[ks[cut]]
    bins.splice(at, 1, bin(ks.slice(0, cut)), bin(ks.slice(cut)))
  }
  const rgb = new Uint8Array(bins.length * 3)
  bins.forEach(({ ks }, i) => {
    // Pure white stays pure white: a tinted background is the first thing one sees.
    if (ks.includes(32767)) { rgb.fill(255, 3 * i, 3 * i + 3); return }
    const w = ks.reduce((s, k) => s + n[k], 0)
    for (let c = 0; c < 3; c++) rgb[3 * i + c] = Math.round(ks.reduce((s, k) => s + sum[3 * k + c], 0) / w)
  })
  const map = new Uint8Array(32768)
  for (let k = 0; k < 32768; k++) {
    const q = [k >> 10, (k >> 5) & 31, k & 31].map(v => v * 8 + 4)
    let best = Infinity
    for (let i = 0; i < bins.length; i++) {
      const d = (rgb[3 * i] - q[0]) ** 2 + (rgb[3 * i + 1] - q[1]) ** 2 + (rgb[3 * i + 2] - q[2]) ** 2
      if (d < best) { best = d; map[k] = i }
    }
  }
  return { rgb, map }
}

/** LZW as GIF wants it, with 8-bit symbols, in blocks of at most 255 bytes. */
function lzw(px: Uint8Array): Uint8Array {
  const out = new Uint8Array(px.length * 2 + 1024)
  let at = 1, start = 0, acc = 0, bits = 0
  const byte = (b: number) => { if (at - start - 1 === 255) { out[start] = 255; start = at++ } out[at++] = b }
  const put = (code: number, width: number) => { acc |= code << bits; bits += width; while (bits >= 8) { byte(acc & 255); acc >>>= 8; bits -= 8 } }
  // child[prefix * 256 + symbol] is the code of the longer string, stamped with the dictionary it belongs to.
  const child = new Uint32Array(4096 * 256)
  let round = 1, next = 258, width = 9, cur = px[0]
  put(256, 9)
  for (let i = 1; i < px.length; i++) {
    const s = cur * 256 + px[i], c = child[s]
    if (c >>> 12 === round) { cur = c & 4095; continue }
    put(cur, width)
    if (next < 4096) { child[s] = (round << 12) | next; if (next++ === 1 << width) width++ }
    else { put(256, width); round++; next = 258; width = 9 }
    cur = px[i]
  }
  put(cur, width)
  // The decoder adds its entry one code later, and may widen before the end code.
  if (next === 1 << width && width < 12) width++
  put(257, width)
  if (bits) byte(acc & 255)
  out[start] = at - start - 1
  out[at++] = 0
  return out.subarray(0, at)
}

/** Writes an endless GIF one picture at a time. Later pictures store only the rectangle that changed. */
export class Gif {
  private parts: Uint8Array[] = []
  private last: Uint8Array | null = null
  private w: number
  private h: number
  private map: Uint8Array
  /** delay is in hundredths of a second, the unit of the format. */
  private delay: number
  constructor(w: number, h: number, pal: { rgb: Uint8Array; map: Uint8Array }, delay: number) {
    this.w = w; this.h = h; this.map = pal.map; this.delay = delay
    const table = new Uint8Array(768)
    table.set(pal.rgb)
    this.parts.push(Uint8Array.of(71, 73, 70, 56, 57, 97, w & 255, w >> 8, h & 255, h >> 8, 0xf7, 0, 0), table,
      Uint8Array.of(33, 255, 11, ...new TextEncoder().encode('NETSCAPE2.0'), 3, 1, 0, 0, 0))
  }
  add(rgba: Uint8Array): void {
    const { w, h, last } = this
    const px = new Uint8Array(w * h)
    for (let i = 0; i < px.length; i++) px[i] = this.map[key(rgba, 4 * i)]
    let [x0, y0, x1, y1] = [0, 0, w - 1, h - 1]
    if (last) {
      [x0, y0, x1, y1] = [w, h, -1, -1]
      for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (px[i] !== last[i]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y }
      // Nothing changed. The picture still has to last its time, so store one pixel.
      if (x1 < 0) x0 = y0 = x1 = y1 = 0
    }
    const [cw, ch] = [x1 - x0 + 1, y1 - y0 + 1]
    const crop = new Uint8Array(cw * ch)
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const i = (y + y0) * w + x + x0; crop[y * cw + x] = last && px[i] === last[i] ? 255 : px[i] }
    const u16 = (v: number) => [v & 255, v >> 8]
    // Leave the previous picture in place. Colour 255 is transparent: "as before".
    this.parts.push(Uint8Array.of(33, 249, 4, last ? 5 : 4, ...u16(this.delay), 255, 0, 44, ...u16(x0), ...u16(y0), ...u16(cw), ...u16(ch), 0, 8), lzw(crop).slice())
    this.last = px
  }
  end(): Uint8Array {
    const out = new Uint8Array(this.parts.reduce((s, p) => s + p.length, 1))
    let o = 0
    for (const p of this.parts) { out.set(p, o); o += p.length }
    out[o] = 59
    return out
  }
}
