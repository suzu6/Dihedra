// Builds what would go to npm into build/npm: JavaScript and types, one file per module so that a bundler leaves out what is not used.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { cpSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
const out = 'build/npm', root = JSON.parse(readFileSync('package.json', 'utf8'))
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true })
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.package.json'], { stdio: 'inherit' })
// The compiler renames imports in the JavaScript only. Older versions of it cannot read the .ts names that stay in the types.
for (const f of globSync(`${out}/lib/**/*.d.ts`)) writeFileSync(f, readFileSync(f, 'utf8').replace(/((?:from |import\()['"]\.[^'"]*)\.ts(?=['"])/g, '$1.js'))
// A worker cannot count on a bundler, so it is one file.
await build({ entryPoints: ['src/viewer/worker.ts'], outfile: `${out}/lib/src/viewer/worker.js`, bundle: true, minify: true, format: 'esm', target: 'es2022', charset: 'utf8' })
for (const f of ['README.md', 'LICENSE']) cpSync(f, `${out}/${f}`)
const { name, version, description, type, license, engines, private: hold } = root
const js = f => f.replace(/^(\.\/)?/, './lib/').replace(/\.ts$/, '.js')
const exports = Object.fromEntries(Object.entries(root.exports).map(([k, f]) => [k, k === './worker' ? js(f) : { types: js(f).replace(/\.js$/, '.d.ts'), default: js(f) }]))
writeFileSync(`${out}/package.json`, JSON.stringify({
  name, version, private: hold, description, type, license, engines,
  repository: { type: 'git', url: 'git+https://github.com/suzu6/Dihedra.git' },
  // Importing a module does nothing by itself, except starting the worker and the command.
  sideEffects: ['./lib/src/viewer/worker.js', './lib/cli/dihedra.js'],
  bin: { dihedra: js(root.bin.dihedra) }, exports,
  peerDependencies: { 'dihedra-png': version }, peerDependenciesMeta: { 'dihedra-png': { optional: true } },
}, null, 2) + '\n')
