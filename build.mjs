import { build, context } from 'esbuild'
import { execFile } from 'node:child_process'
import { cp, mkdir } from 'node:fs/promises'
import { promisify } from 'node:util'
// index.html is the page of examples, and viewer.html the viewer. Not minified on purpose: the published page stays readable.
const options = { entryPoints: { app: 'src/app/main.ts', worker: 'src/viewer/worker.ts', site: 'src/site/main.ts' }, outdir: 'dist', bundle: true, format: 'esm', target: 'es2023', charset: 'utf8' }
await mkdir('dist/examples', { recursive: true })
await cp('src/app/index.html', 'dist/viewer.html'); await cp('src/app/style.css', 'dist/style.css')
await cp('src/site/index.html', 'dist/index.html'); await cp('src/site/site.css', 'dist/site.css')
await cp('examples', 'dist/examples', { recursive: true })
// The picture beside the command on the page is what that command draws.
await promisify(execFile)(process.execPath, ['cli/dihedra.ts', 'figure', 'examples/ala2.dtrj', 'examples/ramachandran.json', '-o', 'dist/ramachandran.gif', '--frames', '0:300:6', '--fps', '8', '--dpi', '110'])
  .catch(e => console.warn(`dist/ramachandran.gif was not drawn: ${e.stderr || e.message}`))
if (process.argv.includes('--serve')) {
  const c = await context(options)
  await c.watch()
  const { port } = await c.serve({ servedir: 'dist', host: '127.0.0.1', port: 5178 })
  console.log(`http://127.0.0.1:${port}`)
} else await build(options)
