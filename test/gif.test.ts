import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Gif, palette } from '../cli/gif.ts'
import { parseFrames } from '../cli/movie.ts'
import { decode } from './gif.ts'

test('a reader sees exactly the colours that were written, for noise, plain areas and unchanged pictures', () => {
  let s = 1
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647)
  const [w, h] = [97, 61]
  const pictures = Array.from({ length: 5 }, (_, f) => {
    const p = new Uint8Array(w * h * 4).fill(255)
    // Picture 2 is all white. The others alternate between a ramp and noise, which fills the LZW dictionary.
    if (f !== 2) for (let y = 5; y < 55; y++) for (let x = 4 * f; x < 70 + 4 * f; x++) p.set(f % 2 ? [rnd() * 256, rnd() * 256, rnd() * 256] : [3 * x, 4 * y, 90], 4 * (y * w + x))
    return p
  })
  pictures.push(pictures[4])
  const pal = palette(pictures), gif = new Gif(w, h, pal, 7)
  for (const p of pictures) gif.add(p)
  const g = decode(gif.end())
  assert.deepEqual([g.w, g.h, g.delays], [w, h, Array(6).fill(7)])
  pictures.forEach((p, f) => {
    const want = new Uint8Array(w * h * 3)
    for (let i = 0; i < w * h; i++) { const k = pal.map[((p[4 * i] >> 3) << 10) | ((p[4 * i + 1] >> 3) << 5) | (p[4 * i + 2] >> 3)]; want.set(pal.rgb.subarray(3 * k, 3 * k + 3), 3 * i) }
    assert.ok(Buffer.from(g.pictures[f]).equals(want), `picture ${f}`)
  })
  assert.deepEqual([...g.pictures[2].subarray(0, 3)], [255, 255, 255])
})

test('few colours are kept as they are', () => {
  const p = Uint8Array.from([255, 255, 255, 255, 32, 125, 224, 255, 244, 114, 48, 255])
  const { rgb, map } = palette([p])
  assert.equal(rgb.length, 9)
  const at = (r: number, g: number, b: number) => [...rgb.subarray(3 * map[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)]).subarray(0, 3)]
  assert.deepEqual([at(32, 125, 224), at(244, 114, 48)], [[32, 125, 224], [244, 114, 48]])
})

test('frames are chosen like a slice, and evenly when nothing is given', () => {
  assert.deepEqual(parseFrames('2:9:3', 20).frames, [2, 5, 8])
  assert.deepEqual(parseFrames(':3', 20).frames, [0, 1, 2])
  assert.deepEqual(parseFrames('18:', 20).frames, [18, 19])
  assert.deepEqual(parseFrames(undefined, 200), { frames: Array.from({ length: 200 }, (_, i) => i), notes: [] })
  const auto = parseFrames(undefined, 1701)
  assert.ok(auto.frames.length <= 200 && auto.frames.at(-1)! <= 1700 && /1 of every 9 /.test(auto.notes[0]))
  for (const bad of ['5', '5:5', '0:21', '0:9:0', 'a:b', '-3:']) assert.throws(() => parseFrames(bad, 20), /--frames/, bad)
  assert.throws(() => parseFrames('0:5000', 5000), /larger step/)
})
