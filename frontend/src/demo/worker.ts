/// <reference lib="webworker" />
import { PGlite } from '@electric-sql/pglite'
import { pinClock } from './clock'
import { START_STEPS, type FromWorker, type RuntimeManifest, type StartStep, type ToWorker } from './protocol'

// Runs the app's server for the page, off the page's own thread so the page keeps drawing while the
// server starts. The database and Python both live here, in memory, so closing or reloading the page
// ends them and the next visit starts from the built data again

declare const self: DedicatedWorkerGlobalScope

type PyodideInterface = {
  loadPackage(names: string[], options?: { messageCallback?: (message: string) => void }): Promise<void>
  unpackArchive(buffer: ArrayBuffer, format: string, options?: { extractDir?: string }): void
  runPython(code: string): unknown
  runPythonAsync(code: string): Promise<unknown>
  pyimport(name: string): DemoServer
  globals: { set(name: string, value: unknown): void }
}

type DemoServer = {
  answer(
    method: string,
    path: string,
    headersJson: string,
    body: Uint8Array | undefined,
  ): Promise<[number, string, Uint8Array<ArrayBuffer>]>
}

let server: DemoServer | null = null
const waiting: Extract<ToWorker, { type: 'request' }>[] = []

function send(message: FromWorker, transfer: Transferable[] = []): void {
  self.postMessage(message, transfer)
}

async function download(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`The demo couldn't load ${url} (${response.status})`)
  return response.arrayBuffer()
}

async function startDatabase(runtimeUrl: string): Promise<PGlite> {
  const data = new Blob([await download(`${runtimeUrl}database.tar.gz`)])
  return PGlite.create({ loadDataDir: data })
}

async function startPython(runtimeUrl: string, manifest: RuntimeManifest, step: (s: StartStep) => void) {
  const indexURL = `${runtimeUrl}pyodide/`
  const [{ loadPyodide }, python, serverFiles] = await Promise.all([
    import(/* @vite-ignore */ `${indexURL}pyodide.mjs`) as Promise<{
      loadPyodide(options: { indexURL: string }): Promise<PyodideInterface>
    }>,
    download(`${runtimeUrl}python.tar.gz`),
    download(`${runtimeUrl}server.tar.gz`),
  ])
  const pyodide = await loadPyodide({ indexURL })
  step('libraries')
  await pyodide.loadPackage(manifest.pyodidePackages, { messageCallback: () => {} })
  const sitePackages = pyodide.runPython('import site; site.getsitepackages()[0]') as string
  pyodide.unpackArchive(python, archiveFormat(python), { extractDir: sitePackages })
  pyodide.unpackArchive(serverFiles, archiveFormat(serverFiles), { extractDir: '/' })
  return pyodide
}

/**
 * Whether an archive arrived still compressed. A host may serve a .gz file as compressed content, so
 * the browser hands over the plain archive
 */
function archiveFormat(archive: ArrayBuffer): 'gztar' | 'tar' {
  const [first, second] = new Uint8Array(archive, 0, 2)
  return first === 0x1f && second === 0x8b ? 'gztar' : 'tar'
}

async function start(message: Extract<ToWorker, { type: 'start' }>): Promise<void> {
  pinClock(message.clockOffsetMs)
  const manifest = (await (await fetch(`${message.runtimeUrl}manifest.json`)).json()) as RuntimeManifest

  // The database and Python load side by side, in either order, so a step is passed on only when it
  // is further along than the last, and the bar only grows
  let reached = -1
  const step = (s: StartStep) => {
    const index = START_STEPS.indexOf(s)
    if (index <= reached) return
    reached = index
    send({ type: 'step', step: s })
  }
  step('database')
  const [database, pyodide] = await Promise.all([
    startDatabase(message.runtimeUrl).then((db) => {
      step('python')
      return db
    }),
    startPython(message.runtimeUrl, manifest, step),
  ])

  step('server')
  pyodide.globals.set('demo_database', database)
  pyodide.globals.set('demo_origin', message.origin)
  pyodide.globals.set('show_email', (recipient: string, subject: string, text: string) =>
    send({ type: 'email', recipient, subject, text }),
  )
  await pyodide.runPythonAsync(`
import sys
sys.path.insert(0, "/srv")
import runtime
runtime.install(demo_database)
import server
await server.start(demo_origin, show_email)
`)
  server = pyodide.pyimport('server')
  send({ type: 'ready' })
  for (const request of waiting.splice(0)) void answer(request)
}

async function answer(request: Extract<ToWorker, { type: 'request' }>): Promise<void> {
  if (!server) {
    waiting.push(request)
    return
  }
  const [status, headersJson, body] = await server.answer(
    request.method,
    request.path,
    JSON.stringify(request.headers),
    // Python reads undefined as None, and null as a JavaScript null of its own
    request.body ?? undefined,
  )
  send({ type: 'response', id: request.id, status, headers: JSON.parse(headersJson), body }, [body.buffer])
}

self.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data
  if (message.type === 'start') {
    start(message).catch((error: unknown) => send({ type: 'failed', message: String(error) }))
  } else {
    // A fault outside the app answers as a server's does, with no reason for the screen to quote, and
    // the error stays in the console
    answer(message).catch((error: unknown) => {
      console.error(error)
      send({
        type: 'response',
        id: message.id,
        status: 500,
        headers: [['content-type', 'text/plain; charset=utf-8']],
        body: new TextEncoder().encode('Internal Server Error'),
      })
    })
  }
}
