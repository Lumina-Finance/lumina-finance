/**
 * Covers a review decision the server refuses, through the query cache the app runs on
 *
 * These tests catch an item decided in another tab or on another device, or withdrawn by the bank,
 * staying in the review block after a decision on it fails here, whether that was Add to ledger, a
 * bulk add or dismissal, a press of Approve all or Approve selected or any other decision, and the waiting counts beside
 * the block staying as they were. A refused press of Reapply updated rules changes nothing, so it must leave
 * the list as it is, offer included, and a press that went through must read the list again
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
import {
  addReviewItemMutationOptions,
  applyRulesToReviewItemsMutationOptions,
  approveAllReviewItemsMutationOptions,
  bulkAddReviewItemsMutationOptions,
  bulkApproveReviewItemsMutationOptions,
  bulkDismissReviewItemsMutationOptions,
  resolveReviewItemMutationOptions,
} from '@/api/bank-sync/hooks'
import { accountKeys, bankSyncKeys, transactionKeys } from '@/api/cache/queryKeys'
import { createReviewItem } from '@tests/api/cache/updates/fixtures'

let queryClient: QueryClient

const reviewKeys: QueryKey[] = [
  bankSyncKeys.reviewItems(undefined),
  bankSyncKeys.reviewBacklogs(undefined),
  bankSyncKeys.links(),
]
const untouchedKeys: QueryKey[] = [transactionKeys.list({}), accountKeys.detail('account-1')]

function expectInvalidated(keys: QueryKey[], invalidated: boolean): void {
  for (const key of keys) {
    expect(queryClient.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(invalidated)
  }
}

const refusals = [
  [
    'Add to ledger on an item dismissed elsewhere',
    () =>
      new MutationObserver(queryClient, addReviewItemMutationOptions(queryClient)).mutate({
        itemId: 'item-1',
        payload: { category_id: 'groceries', merchant_id: 'merchant-1', dt: '2026-10-04', amount: -1250 },
      }),
    new ApiError("This item was dismissed, so the item can't be added to your ledger", 409),
  ],
  [
    'a dismissal of an item added to the ledger elsewhere',
    () =>
      new MutationObserver(queryClient, resolveReviewItemMutationOptions(queryClient)).mutate({
        itemId: 'item-1',
        resolution: 'dismiss',
        accountId: 'account-1',
      }),
    new ApiError("This item is already in your ledger, so you can't dismiss the item", 409),
  ],
  [
    'a bulk add with a category refused for the items',
    () =>
      new MutationObserver(queryClient, bulkAddReviewItemsMutationOptions(queryClient)).mutate({
        scope: undefined,
        items: [createReviewItem('item-1', 'new')],
        values: { merchant_id: 'merchant-1', category_id: 'transfer' },
      }),
    new ApiError('Choose the account on the other side of this transfer', 422),
  ],
  [
    'a press of Approve all the server could not take',
    () =>
      new MutationObserver(queryClient, approveAllReviewItemsMutationOptions(queryClient)).mutate({
        scope: undefined,
      }),
    new ApiError('Something went wrong', 500),
  ],
  [
    'a press of Approve selected the server could not take',
    () =>
      new MutationObserver(queryClient, bulkApproveReviewItemsMutationOptions(queryClient)).mutate({
        scope: undefined,
        items: [createReviewItem('item-1', 'new')],
      }),
    new ApiError('Something went wrong', 500),
  ],
  [
    'a bulk dismissal the server could not take',
    () =>
      new MutationObserver(queryClient, bulkDismissReviewItemsMutationOptions(queryClient)).mutate({
        scope: undefined,
        items: [createReviewItem('item-1', 'new')],
      }),
    new ApiError('Something went wrong', 500),
  ],
] as const

beforeEach(() => {
  authenticatedFetchMock.mockReset()
  vi.useFakeTimers()
  queryClient = new QueryClient()
  for (const key of [...reviewKeys, ...untouchedKeys]) queryClient.setQueryData(key, {})
})

afterEach(() => {
  queryClient.clear()
  vi.useRealTimers()
})

describe('a review decision the server refuses', () => {
  it.each(refusals)('reads the inbox and its waiting counts again after %s', async (_, decide, refusal) => {
    authenticatedFetchMock.mockRejectedValue(refusal)

    const sent = decide().catch((error: unknown) => error)
    await vi.runAllTimersAsync()

    expect(await sent).toBe(refusal)
    expectInvalidated(reviewKeys, true)
    expectInvalidated(untouchedKeys, false)
  })
})

describe('a press of Reapply updated rules', () => {
  const press = () => new MutationObserver(queryClient, applyRulesToReviewItemsMutationOptions(queryClient)).mutate()

  it('leaves the list, and so the offer, as it is when the server refuses it', async () => {
    const refusal = new ApiError('Something went wrong', 500)
    authenticatedFetchMock.mockRejectedValue(refusal)

    const sent = press().catch((error: unknown) => error)
    await vi.runAllTimersAsync()

    expect(await sent).toBe(refusal)
    expectInvalidated(reviewKeys, false)
  })

  it('reads the list again once the server has saved the values', async () => {
    authenticatedFetchMock.mockResolvedValue({ changed_count: 2 })

    const sent = press()
    await vi.runAllTimersAsync()

    expect(await sent).toEqual({ changed_count: 2 })
    expectInvalidated([bankSyncKeys.reviewItems(undefined)], true)
    expectInvalidated(untouchedKeys, false)
  })
})
