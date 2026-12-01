// Serve the built browser demo the way any static web server would, for the demo's own checks
//
//     node demo/serve.ts
//
// Each file in frontend/dist-demo is served as it is, and any other address gets index.html, since
// the app reads its own address to choose the screen. Listens on the loopback only

import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { DEMO_DIST_DIR, DEMO_PORT } from './paths.ts'

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css',
  '.gz': 'application/gzip',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.mjs': 'text/javascript',
  '.whl': 'application/zip',
  '.zip': 'application/zip',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
}

/**
 * Finds the file an address names inside the build, or null when it names none
 */
async function findFile(pathname: string): Promise<string | null> {
  const file = path.join(DEMO_DIST_DIR, path.normalize(decodeURIComponent(pathname)))
  if (!file.startsWith(DEMO_DIST_DIR)) return null
  try {
    return (await stat(file)).isFile() ? file : null
  } catch {
    return null
  }
}

createServer(async (request, response) => {
  const { pathname } = new URL(request.url ?? '/', 'http://localhost')
  const file = (await findFile(pathname)) ?? path.join(DEMO_DIST_DIR, 'index.html')
  response.writeHead(200, { 'Content-Type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream' })
  response.end(await readFile(file))
}).listen(DEMO_PORT, '127.0.0.1')
