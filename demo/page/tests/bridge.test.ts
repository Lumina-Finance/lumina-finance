/**
 * Covers how the demo hands the app's requests to the server in its worker: every request to the API
 * goes there with its path, query, headers and body, and nothing the app asks the API for reaches the
 * network
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchFromServer } from '@/api/server'
import { installServerApi, startServer, type DemoServer } from '@demo/bridge'
import type { FromWorker, ToWorker } from '@demo/protocol'

// The page's own address. An API base without a host is read against it
const PAGE_ORIGIN = 'http://demo.test'

// The demo build's API address, set before the app's modules read it, whatever a developer's own settings name
vi.hoisted(() => {
  vi.stubEnv('VITE_API_URL', '/api')
})

// A browser reads an address without a host against the page, and the test runner's requests don't
class PageRequest extends Request {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(typeof input === 'string' ? new URL(input, PAGE_ORIGIN) : input, init)
  }
}

const networkFetch = vi.fn()
const pageReplace = vi.fn()
const serverRequest = vi.fn<DemoServer['request']>()

beforeEach(() => {
  networkFetch.mockReset()
  networkFetch.mockResolvedValue(new Response('emoji data'))
  pageReplace.mockReset()
  serverRequest.mockReset()
  serverRequest.mockResolvedValue(new Response(JSON.stringify([{ id: 'chequing' }]), { status: 200 }))
  vi.stubGlobal('location', { origin: PAGE_ORIGIN, replace: pageReplace })
  vi.stubGlobal('fetch', networkFetch)
  vi.stubGlobal('Request', PageRequest)
  installServerApi({ ready: Promise.resolve(), request: serverRequest })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('installServerApi', () => {
  it('sends a read to the server with its path and query, and gives back its answer', async () => {
    const response = await fetchFromServer('/accounts?include_archived=false')

    expect(await response.json()).toEqual([{ id: 'chequing' }])
    const [method, path, , body] = serverRequest.mock.calls[0]
    expect([method, path, body]).toEqual(['GET', '/accounts?include_archived=false', null])
    expect(networkFetch).not.toHaveBeenCalled()
  })

  it('sends a change with its body and the page’s address, as a browser would', async () => {
    await fetchFromServer('/accounts', { method: 'POST', body: JSON.stringify({ name: 'Savings' }) })

    const [method, path, headers, body] = serverRequest.mock.calls[0]
    expect([method, path]).toEqual(['POST', '/accounts'])
    expect(headers.get('Origin')).toBe(PAGE_ORIGIN)
    expect(new TextDecoder().decode(body!)).toBe('{"name":"Savings"}')
  })

  it('opens the demo again from its first screen when the visitor signs out', async () => {
    void fetchFromServer('/auth/logout', { method: 'POST' })

    await vi.waitFor(() => expect(pageReplace).toHaveBeenCalledWith(import.meta.env.BASE_URL))
    expect(serverRequest).not.toHaveBeenCalled()
    expect(networkFetch).not.toHaveBeenCalled()
  })

  it('leaves a request for one of the page’s own files to the network', async () => {
    const response = await fetch(`${PAGE_ORIGIN}/assets/emoji.json`)

    expect(await response.text()).toBe('emoji data')
    expect(networkFetch).toHaveBeenCalledOnce()
    expect(serverRequest).not.toHaveBeenCalled()
  })

  it('leaves another site’s address that starts like the API to the network', async () => {
    await fetch('https://elsewhere.example/api/accounts')
    await fetch(`${PAGE_ORIGIN}/apix/accounts`)

    expect(networkFetch).toHaveBeenCalledTimes(2)
    expect(serverRequest).not.toHaveBeenCalled()
  })

  it('sends a read without the page’s address, as a browser would', async () => {
    await fetchFromServer('/accounts')

    const [, , headers] = serverRequest.mock.calls[0]
    expect(headers.get('Origin')).toBeNull()
  })
})

describe('startServer', () => {
  // A worker that records what the page sends it, and lets a test answer as the server would
  class FakeWorker {
    static last: FakeWorker
    sent: ToWorker[] = []
    onmessage: ((event: MessageEvent<FromWorker>) => void) | null = null
    onerror: ((event: ErrorEvent) => void) | null = null
    constructor() {
      FakeWorker.last = this
    }
    postMessage(message: ToWorker) {
      this.sent.push(message)
    }
    answer(message: FromWorker) {
      this.onmessage?.({ data: message } as MessageEvent<FromWorker>)
    }
  }

  const events = { onStep: vi.fn(), onEmail: vi.fn() }

  beforeEach(() => {
    vi.stubGlobal('Worker', FakeWorker)
  })

  it('gives back an answer with no body, such as a deletion’s, without failing', async () => {
    const server = startServer(0, '/runtime/', events)
    const answer = server.request('DELETE', '/tags/1', new Headers(), null)
    const request = FakeWorker.last.sent.find((message) => message.type === 'request')!

    FakeWorker.last.answer({ type: 'response', id: request.id, status: 204, headers: [], body: new Uint8Array(0) })

    const response = await answer
    expect(response.status).toBe(204)
    expect(await response.text()).toBe('')
  })

  it('passes each start step and email on, and settles once the server is ready', async () => {
    const server = startServer(0, '/runtime/', events)

    FakeWorker.last.answer({ type: 'step', step: 'python' })
    FakeWorker.last.answer({ type: 'email', recipient: 'demo@example.com', subject: 'Confirm', text: '' })
    FakeWorker.last.answer({ type: 'ready' })

    await expect(server.ready).resolves.toBeUndefined()
    expect(events.onStep).toHaveBeenCalledWith('python')
    expect(events.onEmail).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Confirm' }))
  })

  it('fails with the server’s reason when it can’t start', async () => {
    const server = startServer(0, '/runtime/', events)

    FakeWorker.last.answer({ type: 'failed', message: 'The database would not open' })

    await expect(server.ready).rejects.toThrow('The database would not open')
  })
})
