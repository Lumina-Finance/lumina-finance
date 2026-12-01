// Downloads what the build ships, checked against the hash it was expected to have

import { createHash } from 'node:crypto'

/**
 * Downloads a file, failing when it doesn't match the SHA-256 given, since the page runs what the
 * build ships
 */
export async function download(url, sha256) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  // A plain Uint8Array, since Pyodide refuses Node's Buffer
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (sha256 && createHash('sha256').update(bytes).digest('hex') !== sha256) {
    throw new Error(`${url} doesn't match the hash it was expected to have`)
  }
  return bytes
}
