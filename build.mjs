import { build, context } from 'esbuild'
import { cp, mkdir } from 'node:fs/promises'
// Not minified on purpose: the published page stays readable.
const options = { entryPoints: { app: 'src/app/main.ts', worker: 'src/app/worker.ts' }, outdir: 'dist', bundle: true, format: 'esm', target: 'es2023', charset: 'utf8' }
await mkdir('dist/examples', { recursive: true })
await cp('src/app/index.html', 'dist/index.html'); await cp('src/app/style.css', 'dist/style.css')
await cp('examples', 'dist/examples', { recursive: true })
if (process.argv.includes('--serve')) {
  const c = await context(options)
  await c.watch()
  const { port } = await c.serve({ servedir: 'dist', host: '127.0.0.1', port: 5178 })
  console.log(`http://127.0.0.1:${port}`)
} else await build(options)
