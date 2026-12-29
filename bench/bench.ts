// Reading and analysis speed in Node. Writes a synthetic water box as XYZ to a temporary file, and removes it.
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { once } from 'node:events'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { readXyz, series, findBonds, rdf } from '../src/index.ts'
import { waterBox } from '../src/app/bench.ts'

const time = async <T>(f: () => T | Promise<T>): Promise<[T, number]> => { const t = performance.now(); const r = await f(); return [r, performance.now() - t] }
const dir = await mkdtemp(join(tmpdir(), 'dihedra-'))
console.log(`${cpus()[0].model}, Node ${process.version}`)
try {
  for (const [m, frames] of [[15, 400], [32, 40], [70, 4]]) {
    const t = waterBox(m, frames), file = join(dir, `${m}.xyz`), w = createWriteStream(file)
    for (const p of t.frames) {
      const l = [`${t.n}\nLattice="${Array.from(t.cells[0]!.m).join(' ')}"`]
      for (let i = 0; i < t.n; i++) l.push(`${t.symbols[i]} ${p[3 * i].toFixed(5)} ${p[3 * i + 1].toFixed(5)} ${p[3 * i + 2].toFixed(5)}`)
      if (!w.write(l.join('\n') + '\n')) await once(w, 'drain')
    }
    w.end(); await once(w, 'finish')
    const mb = (await stat(file)).size / 1e6
    const [r, read] = await time(() => readXyz(createReadStream(file, { highWaterMark: 1 << 20 })))
    const [, ser] = await time(() => series(r, { label: '', atoms: [0, 1, 3, 4] }))
    const [, bond] = await time(() => findBonds(r.frames[0], r.symbols, r.cells[0]))
    const [, g] = m <= 70 ? await time(() => rdf(r, 'O', 'O', { maxFrames: 1 })) : [0, NaN]
    console.log(`${t.n} atoms × ${frames} frames, ${mb.toFixed(0)} MB: read ${(read / 1000).toFixed(2)} s (${(mb / read * 1000).toFixed(0)} MB/s), dihedral over all frames ${ser.toFixed(1)} ms, bonds of one frame ${bond.toFixed(0)} ms, g(r) O–O of one frame ${g.toFixed(0)} ms`)
  }
} finally { await rm(dir, { recursive: true }) }
