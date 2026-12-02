/**
 * Covers what the page learns from the server's answers: that it is in maintenance, and that it stays
 * so until the page loads again. A request that fails for another reason must leave what the page
 * says untouched
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stubLocalStorage } from '@tests/utils/stubLocalStorage'
import { MAINTENANCE_MESSAGE } from '@/api/auth'
import { authenticatedFetch, registerAuthBindings } from '@/api/client'
import { fetchFromServer } from '@/api/server'
import { beginPageLoad, fetchAppVersion, getServerNotice } from '@/api/version'

const fetchMock = vi.fn()

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status })
}

const MAINTENANCE_ANSWER = { detail: 'Back soon', maintenance: true }

beforeEach(() => {
  stubLocalStorage()
  beginPageLoad()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  registerAuthBindings({
    getAccessToken: () => 'access-token',
    getAccessTokenExpiresAt: () => null,
    onSessionRefreshed: () => true,
    onSessionLost: vi.fn(),
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a server in maintenance', () => {
  it('is told to the user as maintenance, not as an unreachable server', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(503, MAINTENANCE_ANSWER))

    await expect(authenticatedFetch('/accounts')).rejects.toMatchObject({
      message: MAINTENANCE_MESSAGE,
      isMaintenance: true,
    })
    expect(getServerNotice('1.0.0')).toBe('maintenance')
  })

  // A screen that went away on the next answer came back with every retry, and each retry asked the server
  it('stays told for the page load, and no request leaves the page afterwards', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(503, MAINTENANCE_ANSWER))
    await expect(authenticatedFetch('/accounts')).rejects.toBeDefined()

    fetchMock.mockResolvedValue(jsonResponse(200, []))
    await expect(authenticatedFetch('/accounts')).rejects.toMatchObject({ isMaintenance: true })
    await expect(fetchFromServer('/version')).resolves.toMatchObject({ status: 503 })
    await expect(fetchAppVersion()).rejects.toMatchObject({ isMaintenance: true })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(getServerNotice('1.0.0')).toBe('maintenance')
  })

  it.each([
    [200, []],
    [401, { detail: 'Not authenticated' }],
    [404, { detail: 'Account not found' }],
    [409, { detail: 'Already imported' }],
    [500, null],
    [502, { detail: 'Could not reach the provider' }],
  ])('is not told when the app answers a request with a %i', async (status, body) => {
    fetchMock.mockResolvedValueOnce(jsonResponse(status, body))
    await fetchFromServer('/accounts')

    expect(getServerNotice('1.0.0')).toBeNull()
  })

  it.each([
    ['a request that needs no session', () => fetchFromServer('/currencies')],
    ['the version request the error screens use', () => fetchAppVersion()],
  ])('is read from %s as well, not only from the data requests', async (_label, send) => {
    fetchMock.mockResolvedValueOnce(jsonResponse(503, MAINTENANCE_ANSWER))
    await send().catch(() => undefined)

    expect(getServerNotice('1.0.0')).toBe('maintenance')
  })

  it('is not guessed from a gateway giving up or a dropped connection', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(503, null))
    await expect(authenticatedFetch('/accounts')).rejects.toMatchObject({ isMaintenance: false })
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await expect(authenticatedFetch('/accounts')).rejects.toBeInstanceOf(TypeError)

    expect(getServerNotice('1.0.0')).toBeNull()
  })
})
