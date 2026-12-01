/**
 * Covers how an export that arrives in parts becomes one file: the token travels from each part to the
 * request for the next, the parts are joined in order, and a part that fails, or one that does not carry
 * the headers the export's protocol needs, leaves no file at all
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/auth'
import { DOWNLOAD_FAILED_MESSAGE, getDownloadFailureMessage } from '@/utils/downloadFailure'

const { authenticatedRequestMock } = vi.hoisted(() => ({
  authenticatedRequestMock: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  authenticatedFetch: vi.fn(),
  authenticatedRequest: authenticatedRequestMock,
}))

import { fetchExportInParts } from '@/api/shared/exportParts'

/** A part as the server answers it: its index, and either the token for the next part or the mark of the last */
function part(text: string, index: number, next?: string) {
  return new Response(text, {
    headers: {
      'Content-Type': 'text/csv',
      'Export-Part-Index': String(index),
      ...(next ? { 'Export-Next-Part': next } : { 'Export-Last-Part': 'true' }),
    },
  })
}

function partWith(text: string, headers: Record<string, string>) {
  return new Response(text, { headers: { 'Content-Type': 'text/csv', ...headers } })
}

beforeEach(() => {
  authenticatedRequestMock.mockReset()
})

describe('fetchExportInParts', () => {
  it('asks for each part with the token the one before answered with and joins them in order', async () => {
    authenticatedRequestMock
      .mockResolvedValueOnce(part('one,', 0, 'token-1'))
      .mockResolvedValueOnce(part('two,', 1, 'token-2'))
      .mockResolvedValueOnce(part('three', 2))

    const file = await fetchExportInParts('/transactions/export?q=coffee', { headers: { Accept: 'text/csv' } })

    expect(await file.text()).toBe('one,two,three')
    expect(file.type).toBe('text/csv')
    const sent = authenticatedRequestMock.mock.calls.map(([path, options]) => [path, options.headers])
    expect(sent).toEqual([
      ['/transactions/export?q=coffee', { Accept: 'text/csv' }],
      ['/transactions/export?q=coffee', { Accept: 'text/csv', 'Export-Part': 'token-1' }],
      ['/transactions/export?q=coffee', { Accept: 'text/csv', 'Export-Part': 'token-2' }],
    ])
  })

  it('gives every part the export timeout, a longer wait than an ordinary request', async () => {
    authenticatedRequestMock.mockResolvedValueOnce(part('a', 0, 'token')).mockResolvedValueOnce(part('b', 1))

    await fetchExportInParts('/me/export')

    const timeouts = authenticatedRequestMock.mock.calls.map(([, options]) => options.timeoutMs)
    expect(timeouts).toHaveLength(2)
    expect(Math.min(...timeouts)).toBeGreaterThan(30_000)
  })

  it('sends the first body once and the later body with every part after it', async () => {
    authenticatedRequestMock.mockResolvedValueOnce(part('a', 0, 'token')).mockResolvedValueOnce(part('b', 1))

    await fetchExportInParts('/auth/profile/export', {
      method: 'POST',
      body: '{"password":"secret"}',
      laterBody: 'null',
    })

    expect(authenticatedRequestMock.mock.calls.map(([, options]) => [options.method, options.body])).toEqual([
      ['POST', '{"password":"secret"}'],
      ['POST', 'null'],
    ])
  })

  it('repeats the same body for every part when no later body is given', async () => {
    authenticatedRequestMock.mockResolvedValueOnce(part('a', 0, 'token')).mockResolvedValueOnce(part('b', 1))

    await fetchExportInParts('/transactions/export', { method: 'POST', body: '{"transaction_ids":["1"]}' })

    expect(authenticatedRequestMock.mock.calls.map(([, options]) => options.body)).toEqual([
      '{"transaction_ids":["1"]}',
      '{"transaction_ids":["1"]}',
    ])
  })

  it('stops with the error of a part that fails, asking for no further part and giving no file', async () => {
    authenticatedRequestMock
      .mockResolvedValueOnce(part('a', 0, 'token-1'))
      .mockRejectedValueOnce(new ApiError('Your data changed during the export', 409))

    await expect(fetchExportInParts('/me/export')).rejects.toMatchObject({ status: 409 })

    expect(authenticatedRequestMock).toHaveBeenCalledTimes(2)
  })

  it('stops asking for parts once its signal is aborted, and gives no file', async () => {
    const controller = new AbortController()
    authenticatedRequestMock.mockImplementationOnce(async () => {
      controller.abort(new DOMException('Left the page', 'AbortError'))
      return part('a', 0, 'token-1')
    })

    await expect(fetchExportInParts('/me/export', { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })

    expect(authenticatedRequestMock).toHaveBeenCalledTimes(1)
    expect(authenticatedRequestMock.mock.calls[0][1].signal).toBe(controller.signal)
  })

  describe('when the parts do not carry what the protocol needs', () => {
    it('gives no file for a part with neither a next token nor the mark of the last part', async () => {
      // A proxy that strips the response headers leaves the first part looking like the whole file
      authenticatedRequestMock.mockResolvedValueOnce(partWith('a', { 'Export-Part-Index': '0' }))

      const failure = await fetchExportInParts('/me/export').catch((error: unknown) => error)

      expect(failure).toBeInstanceOf(Error)
      expect(getDownloadFailureMessage(failure)).toBe(DOWNLOAD_FAILED_MESSAGE)
      expect(authenticatedRequestMock).toHaveBeenCalledTimes(1)
    })

    it('gives no file for a part that both points to a next part and says it is the last', async () => {
      authenticatedRequestMock.mockResolvedValueOnce(
        partWith('a', { 'Export-Part-Index': '0', 'Export-Next-Part': 't', 'Export-Last-Part': 'true' }),
      )

      const failure = await fetchExportInParts('/me/export').catch((error: unknown) => error)

      expect(failure).toBeInstanceOf(Error)
      expect(getDownloadFailureMessage(failure)).toBe(DOWNLOAD_FAILED_MESSAGE)
      expect(authenticatedRequestMock).toHaveBeenCalledTimes(1)
    })

    it('gives no file for a part without its index', async () => {
      authenticatedRequestMock.mockResolvedValueOnce(partWith('a', { 'Export-Last-Part': 'true' }))

      const failure = await fetchExportInParts('/me/export').catch((error: unknown) => error)

      expect(failure).toBeInstanceOf(Error)
      expect(getDownloadFailureMessage(failure)).toBe(DOWNLOAD_FAILED_MESSAGE)
    })

    it('stops after the second request when a part repeats the index of the one before it', async () => {
      // A proxy that strips the request header gets part zero again, whatever token the browser sends
      authenticatedRequestMock
        .mockResolvedValueOnce(part('a', 0, 'token-1'))
        .mockResolvedValueOnce(part('a', 0, 'token-2'))
        .mockResolvedValueOnce(part('a', 0, 'token-3'))

      const failure = await fetchExportInParts('/me/export').catch((error: unknown) => error)

      expect(failure).toBeInstanceOf(Error)
      expect(getDownloadFailureMessage(failure)).toBe(DOWNLOAD_FAILED_MESSAGE)
      expect(authenticatedRequestMock).toHaveBeenCalledTimes(2)
    })

    it('gives no file when a later part is missing the mark of the last part', async () => {
      authenticatedRequestMock
        .mockResolvedValueOnce(part('a', 0, 'token-1'))
        .mockResolvedValueOnce(partWith('b', { 'Export-Part-Index': '1' }))

      const failure = await fetchExportInParts('/me/export').catch((error: unknown) => error)

      expect(failure).toBeInstanceOf(Error)
      expect(getDownloadFailureMessage(failure)).toBe(DOWNLOAD_FAILED_MESSAGE)
    })
  })
})
