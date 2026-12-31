import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { platinumWater, platinumWaterBonds } from '../src/app/bench.ts'

const run = promisify(execFile), root = join(import.meta.dirname, '..')
const text = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const page = await readFile(join(root, 'src/site/index.html'), 'utf8')

test('the commands on the page print what the page shows', async () => {
  const shown = [...page.matchAll(/<pre data-run>node (.*?)<\/pre>\s*<pre class="out">([^]*?)<\/pre>/g)]
  assert.equal(shown.length, 2)
  for (const [, command, out] of shown) assert.ok((await run(process.execPath, text(command).split(' '), { cwd: root })).stdout.startsWith(text(out) + '\n'), command)
})

test('the command under the GIF is the one that the build runs', async () => {
  const command = /<pre data-run>node (.*? figure .*?)<\/pre>/.exec(page)![1].split(' ')
  const built = /process\.execPath, \[(.*?)\]/.exec(await readFile(join(root, 'build.mjs'), 'utf8'))![1].split(', ').map(s => s.slice(1, -1))
  assert.deepEqual(command.map(a => (a === 'figure.gif' ? 'dist/ramachandran.gif' : a)), built)
})

test('the code on the page is the example, and it draws the figure', async () => {
  const code = await readFile(join(root, 'examples/figure.ts'), 'utf8')
  assert.equal(text(/<pre id="example">([^]*?)<\/pre>/.exec(page)![1]) + '\n', code)
  const dir = await mkdtemp(join(tmpdir(), 'dihedra-'))
  try {
    // The example reads and writes below the current folder, so give it one of its own.
    await symlink(join(root, 'examples'), join(dir, 'examples'))
    const { stdout } = await run(process.execPath, [join(root, 'examples/figure.ts')], { cwd: dir })
    assert.match(stdout, /φ: mean −86\.\d ± \d\.\d° \(standard error from block averages, .*SD 31\.1°/)
    assert.match(await readFile(join(dir, 'figure.svg'), 'utf8'), /^<svg/)
  } finally { await rm(dir, { recursive: true }) }
})

test('the synthetic surface has a slab and whole water molecules, which stay whole while it moves', () => {
  const t = platinumWater(12, 2, 8), b = platinumWaterBonds(t), wet: number[] = []
  for (let k = 0; k < b.length; k += 2) if (t.symbols[b[k]] !== 'Pt') wet.push(b[k], b[k + 1])
  assert.equal(wet.length, 4 * t.symbols.filter(s => s === 'O').length)
  for (const p of t.frames) for (let k = 0; k < wet.length; k += 2) assert.ok(Math.abs(Math.hypot(...[0, 1, 2].map(c => p[3 * wet[k] + c] - p[3 * wet[k + 1] + c])) - 0.957) < 1e-3)
})
