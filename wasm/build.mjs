// Compiles kernels.c and stores it as text in src/core/kernels.wasm.ts, so that users need no compiler and no extra file is fetched.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const here = p => fileURLToPath(new URL(p, import.meta.url)), dir = mkdtempSync(join(tmpdir(), 'dihedra-wasm-')), out = join(dir, 'k.wasm')
try {
  execFileSync(process.env.CLANG ?? 'clang', ['--target=wasm32', '-O3', '-msimd128', '-nostdlib', '-fno-builtin', '-Wall', '-Werror', '-Wl,--no-entry', '-Wl,--strip-all', '-Wl,-z,stack-size=16384', '-o', out, here('kernels.c')], { stdio: 'inherit' })
  const b = readFileSync(out)
  writeFileSync(here('../src/core/kernels.wasm.ts'), `// Made from wasm/kernels.c by wasm/build.mjs. Do not edit.\nexport const WASM = '${b.toString('base64')}'\n`)
  console.log(`${b.length} bytes`)
} finally { rmSync(dir, { recursive: true }) }
