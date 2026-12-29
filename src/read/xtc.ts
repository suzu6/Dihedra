import type { Cell } from '../core/types.ts'
import type { Frame } from '../core/source.ts'
import { makeCell } from '../core/cell.ts'
import { Arena, kernels } from '../core/kernels.ts'
import { breather, Skimmer, view, type ByteSource, type Progress } from './bytes.ts'

/*
 * GROMACS XTC. Coordinates are integers (nm × precision), packed with the 3dfcoord scheme: an atom is stored either in full,
 * or as a small offset from the atom before it, in runs of up to 8 atoms. The bit widths of the offsets adapt as it goes.
 */
const MAGIC = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 10, 12, 16, 20, 25, 32, 40, 50, 64, 80, 101, 128, 161, 203, 256, 322, 406, 512, 645, 812, 1024, 1290, 1625, 2048,
  2580, 3250, 4096, 5060, 6501, 8192, 10321, 13003, 16384, 20642, 26007, 32768, 41285, 52015, 65536, 82570, 104031, 131072, 165140, 208063,
  262144, 330280, 416127, 524287, 660561, 832255, 1048576, 1321122, 1664510, 2097152, 2642245, 3329021, 4194304, 5284491, 6658042, 8388607,
  10568983, 13316085, 16777216]
const FIRST = 9
const damaged = (f: number) => new Error(`Frame ${f} of the XTC file is damaged.`)

/** Bits that hold every number below the product of three sizes. */
function bitsOf(s: number[]): number {
  let p = BigInt(s[0]) * BigInt(s[1]) * BigInt(s[2]), n = 0
  while (p > 0n) { p >>= 1n; n++ }
  return n
}
const bitsOfOne = (s: number) => 32 - Math.clz32(s)

/** Where each frame starts and ends. Reads only the headers. */
export async function indexXtc(src: ByteSource, onProgress?: Progress): Promise<{ n: number; start: Float64Array; warnings: string[] }> {
  const s = new Skimmer(src), rest = breather(onProgress), start = [0], warnings: string[] = []
  let n = 0, at = 0
  while (at < src.size) {
    const b = await s.get(at, 96), v = view(b), f = start.length
    if (b.length < 56) { warnings.push(`The file ends inside frame ${f - 1}, which is left out.`); break }
    const magic = v.getInt32(0)
    if (magic !== 1995 && magic !== 2023) {
      if (f === 1) throw new Error('This is not an XTC file.')
      throw damaged(f - 1)
    }
    const m = v.getInt32(4)
    if (m < 1 || m !== v.getInt32(52)) throw damaged(f - 1)
    if (n && m !== n) throw new Error(`Frame ${f - 1} has ${m} atoms, but the first frame has ${n}. A changing atom count is not supported.`)
    n = m
    let end = at + 56 + 12 * m
    if (m > 9) {
      const wide = magic === 2023, h = wide ? 96 : 92
      if (b.length < h) { warnings.push(`The file ends inside frame ${f - 1}, which is left out.`); break }
      const bytes = wide ? Number(v.getBigInt64(88)) : v.getUint32(88)
      end = at + h + Math.ceil(bytes / 4) * 4
    }
    if (end > src.size) { warnings.push(`The file ends inside frame ${f - 1}, which is left out.`); break }
    start.push((at = end))
    await rest(at / src.size)
  }
  if (start.length < 2) throw new Error('The XTC file has no complete frame.')
  return { n, start: Float64Array.from(start), warnings }
}

/** Decodes one frame. With `upTo`, stops once that many atoms are known, and leaves the rest at 0. */
export function decodeXtc(b: Uint8Array, index: number, upTo = Infinity): Frame {
  const v = view(b), n = v.getInt32(4), time = v.getFloat32(12)
  const m = new Float64Array(9)
  for (let k = 0; k < 9; k++) m[k] = +(v.getFloat32(16 + 4 * k) * 10).toPrecision(7)
  const cell: Cell | null = makeCell(m), pos = new Float32Array(3 * n)
  if (n <= 9) {
    for (let k = 0; k < 3 * n; k++) pos[k] = v.getFloat32(56 + 4 * k) * 10
    return { index, pos, cell, time }
  }
  const scale = 10 / v.getFloat32(56), at = v.getInt32(0) === 2023 ? 96 : 92
  const min = [0, 1, 2].map(k => v.getInt32(60 + 4 * k)), size = [0, 1, 2].map(k => v.getInt32(72 + 4 * k) - min[k] + 1)
  const small = v.getInt32(84)
  if (size.some(s => !(s > 0)) || small < FIRST || small >= MAGIC.length || !(scale > 0)) throw damaged(index)
  const k = kernels(), want = Math.min(n, upTo), data = b.subarray(at)
  if (!k) { if (!unpack(data, pos, want, min, size, small, scale)) throw damaged(index); return { index, pos, cell, time } }
  // The kernel reads 8 bytes at a time, so it needs spare ones at the end.
  const a = new Arena(k), from = a.take(data.length + 16), out = a.take(12 * n), one = size.map(bitsOfOne)
  const bits = size.some(s => s > 0xffffff) ? 0 : bitsOf(size), args = [a.i32(min), a.i32(size), bits, a.i32(one)] as const
  new Uint8Array(k.memory.buffer, from, data.length + 16).fill(0, data.length).set(data)
  if (!k.xtc(from, data.length, out, n, want, ...args, small, scale)) throw damaged(index)
  // A run may end a few atoms after the last one that was asked for, but never beyond the frame.
  pos.set(new Float32Array(k.memory.buffer, out, 3 * want))
  return { index, pos, cell, time }
}

/** Returns false when the data does not make sense. */
function unpack(b: Uint8Array, out: Float32Array, want: number, min: number[], size: number[], small: number, scale: number): boolean {
  const limit = b.length * 8, n = out.length / 3
  const separate = size.some(s => s > 0xffffff), bits = separate ? 0 : bitsOf(size), one = size.map(bitsOfOne)
  const [mx, my, mz] = min
  let bit = 0
  /** Up to 32 bits, most significant first. */
  const take = (k: number): number => {
    let r = 0
    while (k > 0) {
      const off = bit & 7, c = Math.min(k, 8 - off)
      r = r * 2 ** c + ((b[bit >> 3] >> (8 - off - c)) & ((1 << c) - 1))
      bit += c; k -= c
    }
    return r
  }
  let X = 0, Y = 0, Z = 0
  /** Three numbers packed as one: (x·sy + y)·sz + z, stored with the least significant byte first. */
  const three = (nbits: number, sy: number, sz: number): void => {
    if (nbits <= 53) {
      let lo = 0, w = 1, k = nbits
      for (; k > 8; k -= 8) {
        const p = bit >> 3, off = bit & 7
        lo += (((b[p] << 8 | b[p + 1]) >> (8 - off)) & 255) * w
        w *= 256; bit += 8
      }
      if (k) lo += take(k) * w
      if (lo < 4294967296) {
        lo = lo >>> 0
        const q = (lo / sz) >>> 0; Z = lo - q * sz
        X = (q / sy) >>> 0; Y = q - X * sy
      } else {
        const q = Math.floor(lo / sz); Z = lo - q * sz
        X = Math.floor(q / sy); Y = q - X * sy
      }
      return
    }
    let big = 0n, w = 0n, k = nbits
    for (; k > 8; k -= 8) { big |= BigInt(take(8)) << w; w += 8n }
    if (k) big |= BigInt(take(k)) << w
    const q = big / BigInt(sz)
    Z = Number(big % BigInt(sz)); Y = Number(q % BigInt(sy)); X = Number(q / BigInt(sy))
  }
  let half = MAGIC[small] >> 1, s = MAGIC[small], run = 0, i = 0, o = 0
  while (i < want) {
    if (separate) { X = take(one[0]); Y = take(one[1]); Z = take(one[2]) } else three(bits, size[1], size[2])
    let px = X + mx, py = Y + my, pz = Z + mz, change = 0
    i++
    if (take(1)) { run = take(5); change = (run % 3) - 1; run -= change + 1 }
    if (run > 0) {
      if (i + run / 3 > n) return false
      for (let k = 0; k < run; k += 3) {
        three(small, s, s)
        const x = X + px - half, y = Y + py - half, z = Z + pz - half
        i++
        if (!k) {
          // The first two atoms are swapped, which packs water better: oxygen comes between its hydrogens.
          out[o++] = x * scale; out[o++] = y * scale; out[o++] = z * scale
          out[o++] = px * scale; out[o++] = py * scale; out[o++] = pz * scale
        } else { out[o++] = x * scale; out[o++] = y * scale; out[o++] = z * scale }
        px = x; py = y; pz = z
      }
    } else { out[o++] = px * scale; out[o++] = py * scale; out[o++] = pz * scale }
    if (change) {
      small += change
      if (small < FIRST || small >= MAGIC.length) return false
      s = MAGIC[small]; half = s >> 1
    }
    if (bit > limit) return false
  }
  return true
}
