import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { chromium } from 'playwright'

const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.gif': 'image/gif' }
/** Serves a folder on this computer only. */
export async function serveFolder(folder: string, headers: Record<string, string> = {}): Promise<{ url: string; close(): void }> {
  const server = createServer(async (q, r) => {
    let path = normalize(decodeURIComponent(new URL(q.url!, 'http://x').pathname))
    if (path.endsWith('/')) path += 'index.html'
    try { const body = await readFile(join(folder, path)); r.writeHead(200, { ...headers, 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body) } catch { r.writeHead(404).end() }
  })
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => server.close() }
}
/** Machines without a GPU draw WebGL in software. */
export const launch = () => chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
