/**
 * Covers what a failed save of a whole connection's accounts or balances reads again
 *
 * These tests catch a refused or unanswered save leaving the list it was made from on screen, so the
 * same out-of-date rows would be sent and refused again, or accounts that were in fact set up would
 * still be offered
 */
import { MutationObserver, QueryClient, type QueryKey } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { authenticatedFetchMock } = vi.hoisted(() => ({
  authenticatedFetchMock: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  authenticatedFetch: authenticatedFetchMock,
}))

import { ApiError } from '@/api/auth'
import { recordConnectionBalanceMatchesMutationOptions, setUpAccountsMutationOptions } from '@/api/bank-sync/hooks'
import { bankSyncKeys } from '@/api/cache/queryKeys'

let queryClient: QueryClient

const setupKey = bankSyncKeys.accountSetup('connection-1')
const matchesKey = bankSyncKeys.balanceMatches('connection-1')

function invalidated(key: QueryKey) {
  return queryClient.getQueryState(key)?.isInvalidated
}

beforeEach(() => {
  authenticatedFetchMock.mockReset()
  vi.useFakeTimers()
  queryClient = new QueryClient()
  for (const key of [setupKey, matchesKey, bankSyncKeys.connections()]) queryClient.setQueryData(key, [])
})

afterEach(() => {
  queryClient.clear()
  vi.useRealTimers()
})

describe('a failed save of a whole connection', () => {
  it.each([
    ['refused', new ApiError('Everyday is already linked to a bank', 409)],
    ['unanswered', new TypeError('Failed to fetch')],
  ])('reads what is left to set up and the connections again when %s', async (_, failure) => {
    authenticatedFetchMock.mockRejectedValue(failure)

    const sent = new MutationObserver(queryClient, setUpAccountsMutationOptions(queryClient))
      .mutate({
        connectionId: 'connection-1',
        start_date: '2026-09-01',
        accounts: [{ external_account_id: 'ACT-1', account_id: 'account-1' }],
      })
      .catch((error: unknown) => error)
    await vi.runAllTimersAsync()

    expect(await sent).toBe(failure)
    expect([invalidated(setupKey), invalidated(bankSyncKeys.connections())]).toEqual([true, true])
  })

  it('reads the balances left to match again', async () => {
    const failure = new ApiError('The difference for Everyday has changed', 409)
    authenticatedFetchMock.mockRejectedValue(failure)

    const sent = new MutationObserver(queryClient, recordConnectionBalanceMatchesMutationOptions(queryClient))
      .mutate({ connectionId: 'connection-1', matches: [{ account_id: 'account-1', offered_amount: 100 }] })
      .catch((error: unknown) => error)
    await vi.runAllTimersAsync()

    expect(await sent).toBe(failure)
    expect(invalidated(matchesKey)).toBe(true)
  })
})
