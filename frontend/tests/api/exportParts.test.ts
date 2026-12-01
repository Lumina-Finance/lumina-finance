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

import { fetchExportInParts, runTrackedExport } from '@/api/shared/exportParts'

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

  it('tells the caller after each part how many rows have arrived out of the whole', async () => {
    const counts = (done: number) => ({ 'Export-Rows-Done': String(done), 'Export-Rows-Total': '30' })
    authenticatedRequestMock
      .mockResolvedValueOnce(partWith('a', { 'Export-Part-Index': '0', 'Export-Next-Part': 't1', ...counts(12) }))
      .mockResolvedValueOnce(partWith('b', { 'Export-Part-Index': '1', 'Export-Next-Part': 't2', ...counts(24) }))
      .mockResolvedValueOnce(partWith('c', { 'Export-Part-Index': '2', 'Export-Last-Part': 'true', ...counts(30) }))
    const onProgress = vi.fn()

    await fetchExportInParts('/me/export', { onProgress })

    expect(onProgress.mock.calls).toEqual([
      [{ rowsDone: 12, rowsTotal: 30 }],
      [{ rowsDone: 24, rowsTotal: 30 }],
      [{ rowsDone: 30, rowsTotal: 30 }],
    ])
  })

  it('tells the caller nothing for a part without counts, and still gives the file', async () => {
    authenticatedRequestMock
      .mockResolvedValueOnce(part('a', 0, 'token-1'))
      .mockResolvedValueOnce(
        partWith('b', { 'Export-Part-Index': '1', 'Export-Last-Part': 'true', 'Export-Rows-Done': 'many' }),
      )
    const onProgress = vi.fn()

    const file = await fetchExportInParts('/me/export', { onProgress })

    expect(await file.text()).toBe('ab')
    expect(onProgress).not.toHaveBeenCalled()
  })

  it.each([
    ['a negative count done', { 'Export-Rows-Done': '-1', 'Export-Rows-Total': '30' }],
    ['a fractional count done', { 'Export-Rows-Done': '1.5', 'Export-Rows-Total': '30' }],
    ['an empty count done', { 'Export-Rows-Done': '', 'Export-Rows-Total': '30' }],
    ['no total', { 'Export-Rows-Done': '12' }],
    ['a negative total', { 'Export-Rows-Done': '12', 'Export-Rows-Total': '-30' }],
    ['a total past the safe range', { 'Export-Rows-Done': '12', 'Export-Rows-Total': '9007199254740993' }],
  ])('tells the caller nothing for a part with %s', async (_, counts) => {
    authenticatedRequestMock.mockResolvedValueOnce(
      partWith('a', { 'Export-Part-Index': '0', 'Export-Last-Part': 'true', ...counts }),
    )
    const onProgress = vi.fn()

    await fetchExportInParts('/me/export', { onProgress })

    expect(onProgress).not.toHaveBeenCalled()
  })

  it.each([
    ['more rows done than the total', '40', '30', { rowsDone: 30, rowsTotal: 30 }],
    ['an export with no rows', '0', '0', { rowsDone: 0, rowsTotal: 0 }],
  ])('tells the caller a part with %s as no more done than the total', async (_, done, total, expected) => {
    authenticatedRequestMock.mockResolvedValueOnce(
      partWith('a', {
        'Export-Part-Index': '0',
        'Export-Last-Part': 'true',
        'Export-Rows-Done': done,
        'Export-Rows-Total': total,
      }),
    )
    const onProgress = vi.fn()

    await fetchExportInParts('/me/export', { onProgress })

    expect(onProgress.mock.calls).toEqual([[expected]])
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

describe('runTrackedExport', () => {
  it('gives no file for an export cancelled after its file arrived but before it stopped pending', async () => {
    vi.useFakeTimers()
    try {
      const controller = new AbortController()
      const tracking = { signal: controller.signal, onProgress: vi.fn() }
      const running = runTrackedExport(800, tracking, async () => new Blob(['a']))
      const settled = running.catch((error: unknown) => error)

      await vi.advanceTimersByTimeAsync(400)
      controller.abort(new DOMException('Cancelled', 'AbortError'))
      await vi.advanceTimersByTimeAsync(400)

      expect(await settled).toMatchObject({ name: 'AbortError' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives the file of an export nobody cancelled', async () => {
    const tracking = { signal: new AbortController().signal, onProgress: vi.fn() }

    const file = await runTrackedExport(0, tracking, async () => new Blob(['a']))

    expect(await file.text()).toBe('a')
  })
})
