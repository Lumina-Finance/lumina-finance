/**
 * Covers how the demo hands the app's requests to the server in its worker: every request to the API
 * goes there with its path, query, headers and body, and nothing the app asks the API for reaches the
 * network
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchFromServer } from '@/api/server'
import { installServerApi, type DemoServer } from '@/demo/bridge'

// The page's own address. An API base without a host is read against it
const PAGE_ORIGIN = 'http://demo.test'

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
})
