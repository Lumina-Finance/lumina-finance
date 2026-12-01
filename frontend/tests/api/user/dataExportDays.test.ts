/**
 * Covers how the export's first and last day are read: asked for at the right address, and only while the
 * dialogue is open. That an answer left over from an earlier opening is never shown is the browser
 * tests' to cover, since it depends on the dialogue mounting afresh at each opening
 */
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { authenticatedFetchMock } = vi.hoisted(() => ({
  authenticatedFetchMock: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  authenticatedFetch: authenticatedFetchMock,
}))

import { userKeys } from '@/api/cache/queryKeys'
import { dataExportDaysQueryOptions } from '@/api/user/hooks'

let queryClient: QueryClient
let unsubscribes: Array<() => void> = []

beforeEach(() => {
  authenticatedFetchMock.mockReset()
  queryClient = new QueryClient()
})

afterEach(() => {
  for (const unsubscribe of unsubscribes) unsubscribe()
  unsubscribes = []
  queryClient.clear()
})

function mountReader(enabled: boolean) {
  const observer = new QueryObserver(queryClient, dataExportDaysQueryOptions(enabled))
  unsubscribes.push(observer.subscribe(() => {}))
  return observer
}

describe('the export days read', () => {
  it('never asks the server while the dialogue is closed', () => {
    mountReader(false)

    expect(authenticatedFetchMock).not.toHaveBeenCalled()
  })

  it('asks for the days at the export days address and keeps them under their own key', async () => {
    authenticatedFetchMock.mockResolvedValue({ first: '2023-05-02', last: '2024-11-20' })
    const observer = mountReader(true)

    await vi.waitFor(() => expect(observer.getCurrentResult().isFetchedAfterMount).toBe(true))

    expect(authenticatedFetchMock.mock.calls).toEqual([
      ['/me/export/days', expect.objectContaining({ signal: expect.any(AbortSignal) })],
    ])
    expect(queryClient.getQueryData(userKeys.exportDays())).toEqual({ first: '2023-05-02', last: '2024-11-20' })
  })
})
