import { API_BASE } from '@/api/config'
import type { FromWorker, StartStep, ToWorker } from './protocol'

const SIGN_OUT_PATH = '/auth/logout'

// Statuses whose answer has no body, where building a Response with one throws
const NO_BODY_STATUSES = new Set([101, 204, 205, 304])

export type ShownEmail = Extract<FromWorker, { type: 'email' }>

type ServerEvents = {
  /** Called as the server's start moves to each step */
  onStep: (step: StartStep) => void
  /** Called with each email the app sends */
  onEmail: (email: ShownEmail) => void
}

/** The app's server, running in a worker beside the page */
export type DemoServer = {
  /** Settles once the server answers requests, or fails with why it couldn't start */
  ready: Promise<void>
  /** Sends one request to the server */
  request(method: string, path: string, headers: Headers, body: Uint8Array | null): Promise<Response>
}

/**
 * Starts the app's server in a worker, from the build's runtime folder
 */
export function startServer(clockOffsetMs: number, runtimeUrl: string, events: ServerEvents): DemoServer {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  const answers = new Map<number, (response: Response) => void>()
  let nextId = 0
  let settle: { resolve: () => void; reject: (error: Error) => void }
  const ready = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject }
  })

  worker.onmessage = (event: MessageEvent<FromWorker>) => {
    const message = event.data
    switch (message.type) {
      case 'step':
        events.onStep(message.step)
        break
      case 'ready':
        settle.resolve()
        break
      case 'failed':
        settle.reject(new Error(message.message))
        break
      case 'email':
        events.onEmail(message)
        break
      case 'response': {
        const body = NO_BODY_STATUSES.has(message.status) ? null : message.body
        answers.get(message.id)?.(new Response(body, { status: message.status, headers: message.headers }))
        answers.delete(message.id)
        break
      }
    }
  }
  worker.onerror = (event) => settle.reject(new Error(event.message || "The demo's server stopped"))

  const post = (message: ToWorker, transfer: Transferable[] = []) => worker.postMessage(message, transfer)
  post({ type: 'start', runtimeUrl, origin: globalThis.location.origin, clockOffsetMs })

  return {
    ready,
    request(method, path, headers, body) {
      const id = nextId++
      const answer = new Promise<Response>((resolve) => answers.set(id, resolve))
      post({ type: 'request', id, method, path, headers: Object.fromEntries(headers), body }, body ? [body.buffer] : [])
      return answer
    },
  }
}

/**
 * Signing out opens the demo again from its first screen, since the demo has no sign-in of its own
 * and a new page starts from the built data
 *
 * The answer never comes. Answering would let the app move to its sign-in page for a moment before
 * the new page replaces it
 */
function restartDemo(): Promise<Response> {
  globalThis.location.replace(import.meta.env.BASE_URL)
  return new Promise<Response>(() => {})
}

/**
 * Sends every request the app makes to its API to the server in the worker, so nothing the app asks
 * for leaves the browser. Requests for the page's own files, such as the emoji list, go out as before
 */
export function installServerApi(server: DemoServer): void {
  const sendRequest = globalThis.fetch.bind(globalThis)
  const apiRoot = new URL(API_BASE, globalThis.location.origin)
  const apiPath = apiRoot.pathname.replace(/\/$/, '')

  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const isApiRequest =
      url.origin === apiRoot.origin && (url.pathname === apiPath || url.pathname.startsWith(`${apiPath}/`))
    if (!isApiRequest) return sendRequest(input, init)

    const path = url.pathname.slice(apiPath.length) + url.search
    const method = request.method.toUpperCase()
    if (method === 'POST' && url.pathname.slice(apiPath.length) === SIGN_OUT_PATH) return restartDemo()

    // A browser adds the page's address to every request but a read, and the server checks it
    const headers = new Headers(request.headers)
    if (method !== 'GET' && method !== 'HEAD') headers.set('Origin', globalThis.location.origin)
    const body = method === 'GET' || method === 'HEAD' ? null : new Uint8Array(await request.arrayBuffer())
    return server.request(method, path, headers, body)
  }
}
