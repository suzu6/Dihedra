type Saver = { save(r: { filename: string; data: Blob }): Promise<unknown> }
declare global { interface Window { claude?: { use?(n: string): Promise<unknown>; hot?: { snapshot(f: () => unknown): void; ready?(f: (d: any) => void): void; data?: any } } } }

let hosted: Promise<Saver | null> | undefined
/** Asks early, because the answer can take a while and a save should follow the click directly. */
export const prepareSave = (): void => { hosted ??= window.claude?.use ? (window.claude.use('downloads') as Promise<Saver | null>) : Promise.resolve(null) }

/** Saves a file, through the host page when there is one and as an ordinary download otherwise. Returns a message to show. */
export async function save(filename: string, data: Blob): Promise<string> {
  prepareSave()
  const s = await hosted
  if (s) {
    try { await s.save({ filename, data }); return `${filename} を保存しました。` }
    catch (e) { return (e as { code?: string }).code === 'declined' ? '保存をやめました。' : `保存できませんでした (${(e as { code?: string }).code ?? e})。「SVGをコピー」なら使えます。` }
  }
  if (window.claude?.use) return 'この表示では保存できません。「SVGをコピー」を使ってください。'
  const a = document.createElement('a')
  a.href = URL.createObjectURL(data); a.download = filename; a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  return `${filename} を書き出しました。`
}

/** Renders an SVG at a print resolution, and records it in the file so that it opens at its printed size. */
export async function toPng(svg: string, widthMm: number, heightMm: number, dpi: number): Promise<Blob> {
  const [w, h] = [Math.round((widthMm / 25.4) * dpi), Math.round((heightMm / 25.4) * dpi)]
  const url = URL.createObjectURL(new Blob([svg.replace(/width="[^"]+mm" height="[^"]+mm"/, `width="${w}" height="${h}"`)], { type: 'image/svg+xml' }))
  try {
    const img = new Image()
    await new Promise((ok, no) => { img.onload = ok; img.onerror = () => no(new Error('SVGを画像にできませんでした。')); img.src = url })
    const c = document.createElement('canvas')
    c.width = w; c.height = h
    const g = c.getContext('2d')!
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h)
    const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/png'))
    if (!blob) throw new Error('この大きさの画像は作れませんでした。')
    return new Blob([withDpi(new Uint8Array(await blob.arrayBuffer()), dpi)], { type: 'image/png' })
  } finally { URL.revokeObjectURL(url) }
}
function withDpi(png: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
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
