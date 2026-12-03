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

// The exchange rates for two years take their provider about 20 seconds to send, and it has cut the
// answer off partway, so a build asks again before failing
const JSON_TRIES = 3

/** Downloads a JSON answer, asked again when the connection breaks before the answer is whole */
export async function downloadJson(url) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`${url} answered ${response.status}`)
      return await response.json()
    } catch (error) {
      // A TypeError is fetch's own failure, a connection broken or refused, which may pass on another try
      if (!(error instanceof TypeError) || attempt === JSON_TRIES) throw error
    }
  }
}
