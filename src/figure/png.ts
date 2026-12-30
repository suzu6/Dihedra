/** Records the resolution in a PNG, so that it opens at its printed size. */
export function withDpi(png: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
  const c = new Uint8Array(21), v = new DataView(c.buffer), ppm = Math.round(dpi / 0.0254)
  v.setUint32(0, 9); c.set([112, 72, 89, 115], 4); v.setUint32(8, ppm); v.setUint32(12, ppm); c[16] = 1
  let crc = ~0
  for (let i = 4; i < 17; i++) { crc ^= c[i]; for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0) }
  v.setUint32(17, ~crc >>> 0)
  // The signature and the IHDR chunk are always the first 33 bytes.
  const out = new Uint8Array(png.length + 21)
  out.set(png.subarray(0, 33)); out.set(c, 33); out.set(png.subarray(33), 54)
  return out
}
