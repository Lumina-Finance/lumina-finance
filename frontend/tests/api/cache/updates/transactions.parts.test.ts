/**
 * Covers how the transaction cache updaters treat a split transaction's parts
 *
 * These tests catch an edit that targets a part not finding it in the cache because it sits inside its
 * split transaction, a deleted refund's link staying on a part until the next refetch, and a change to
 * a split's parts leaving the lists, totals and merchant views that count them showing the old ones
 */
import { QueryClient, type InfiniteData } from '@tanstack/react-query'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  accountKeys,
  budgetKeys,
  dashboardKeys,
  insightsKeys,
  merchantKeys,
  transactionKeys,
  transactionOverviewKeys,
} from '@/api/cache/queryKeys'
import {
  findCachedTransaction,
  findCachedTransactions,
  invalidatePatchedTransactionData,
  removeTransactionFromLists,
  removeTransactionsFromLists,
} from '@/api/cache/updates/transactions'
import type { Transaction } from '@/api/transactions/types'
import { createBankTransaction } from './fixtures'

const base: Transaction = { ...createBankTransaction('base'), bank_source: null }

/** Builds a part of the split `split`, in the account the split is in */
function createPart(id: string, position: number, overrides: Partial<Transaction> = {}): Transaction {
  return { ...base, id, amount: -2000, split_parent_id: 'split', split_position: position, ...overrides }
}

/** Builds a split transaction holding these parts */
function createSplit(parts: Transaction[]): Transaction {
  return { ...base, id: 'split', amount: parts.reduce((sum, part) => sum + part.amount, 0), is_split: true, parts }
}

const first = createPart('part-1', 0)
const second = createPart('part-2', 1)
const split = createSplit([first, second])

let queryClient: QueryClient

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
})

describe('finding a part in the cache', () => {
  it.each(['plain list', 'infinite list', 'detail of its split transaction'] as const)(
    'finds a part, and a split transaction beside it, in a %s',
    (shape) => {
      if (shape === 'plain list') queryClient.setQueryData(transactionKeys.list({}), [split])
      if (shape === 'infinite list') {
        queryClient.setQueryData<InfiniteData<Transaction[]>>(transactionKeys.infinite({}, 1), {
          pages: [[], [split]],
          pageParams: [0, 1],
        })
      }
      if (shape === 'detail of its split transaction') {
        queryClient.setQueryData(transactionKeys.detail(split.id), split)
      }

      expect(findCachedTransaction(queryClient, second.id)).toEqual(second)
      expect(findCachedTransactions(queryClient, [second.id, 'uncached', split.id, first.id])).toEqual([
        second,
        undefined,
        split,
        first,
      ])
    },
  )

  it('finds no part in a split transaction cached without its parts', () => {
    const withoutParts: Transaction = { ...split, parts: undefined }
    queryClient.setQueryData(transactionKeys.list({}), [withoutParts])

    expect(findCachedTransaction(queryClient, first.id)).toBeUndefined()
    expect(findCachedTransaction(queryClient, split.id)).toEqual(withoutParts)
  })
})

describe('deleting a refund linked to a part', () => {
  const refund: Transaction = { ...base, id: 'refund', amount: 500, refund_of_transaction_id: 'part-1' }
  const keptRefund: Transaction = { ...base, id: 'kept-refund', amount: 300, refund_of_transaction_id: 'part-1' }
  const refunded = createSplit([
    createPart('part-1', 0, { refund_transaction_ids: ['refund', 'kept-refund'] }),
    createPart('part-2', 1),
  ])

  /** Caches the refunded split transaction in each shape a screen reads it in, beside its refunds */
  function seedRefundedSplit() {
    queryClient.setQueryData(transactionKeys.list({}), [refunded, refund, keptRefund])
    queryClient.setQueryData<InfiniteData<Transaction[]>>(transactionKeys.infinite({}, 2), {
      pages: [[refunded], [refund, keptRefund]],
      pageParams: [0, 1],
    })
    queryClient.setQueryData(transactionKeys.detail(refunded.id), refunded)
  }

  /** Reads the first part's refund ids and the second part out of each cached shape of the split transaction */
  function readRefundedSplit() {
    const shapes = [
      queryClient.getQueryData<Transaction[]>(transactionKeys.list({}))?.[0],
      queryClient.getQueryData<InfiniteData<Transaction[]>>(transactionKeys.infinite({}, 2))?.pages[0][0],
      queryClient.getQueryData<Transaction>(transactionKeys.detail(refunded.id)),
    ]
    return shapes.map((shape) => ({ links: shape?.parts?.[0].refund_transaction_ids, second: shape?.parts?.[1] }))
  }

  it("drops the deleted refund from its part's links in every cached list and detail, and keeps the part's other refund", () => {
    seedRefundedSplit()

    removeTransactionFromLists(queryClient, 'refund')

    for (const shape of readRefundedSplit()) {
      expect(shape.links).toEqual(['kept-refund'])
      expect(shape.second, 'a part with no link to the deleted refund is as it was').toEqual(refunded.parts?.[1])
    }
    expect(queryClient.getQueryData<Transaction[]>(transactionKeys.list({}))?.map((row) => row.id)).toEqual([
      'split',
      'kept-refund',
    ])
  })

  it('clears the link of a part that was a refund when the expense it refunded is deleted in a bulk delete', () => {
    const refundingPart = createPart('part-2', 1, { amount: 500, refund_of_transaction_id: 'gone-expense' })
    const refundSplit = createSplit([createPart('part-1', 0, { amount: 500 }), refundingPart])
    queryClient.setQueryData(transactionKeys.list({}), [refundSplit])
    const linksBefore = queryClient
      .getQueryData<Transaction[]>(transactionKeys.list({}))?.[0]
      .parts?.map((part) => part.refund_of_transaction_id)
    expect(linksBefore).toEqual([null, 'gone-expense'])

    removeTransactionsFromLists(queryClient, ['gone-expense', 'another'])

    const listed = queryClient.getQueryData<Transaction[]>(transactionKeys.list({}))
    expect(listed?.[0].parts?.map((part) => part.refund_of_transaction_id)).toEqual([null, null])
  })

  it('leaves a split transaction with no link to the deleted transaction as it was', () => {
    const list = [split, refund]
    queryClient.setQueryData(transactionKeys.list({}), list)

    removeTransactionFromLists(queryClient, 'refund')

    expect(queryClient.getQueryData<Transaction[]>(transactionKeys.list({}))?.[0]).toBe(split)
  })
})

describe('changing the parts of a split transaction', () => {
  const parts = [
    { category_id: 'groceries', merchant_id: 'costco', amount: -8000 },
    { category_id: 'household', merchant_id: 'ikea', amount: -4000 },
  ]
  const insightsMerchants = insightsKeys.merchants('2026-09-01', '2026-09-30')
  const lookup = merchantKeys.infinite({}, 20)
  const fresh = {
    list: transactionKeys.list({}),
    detail: transactionKeys.detail('split'),
    overview: transactionOverviewKeys.detail({ account_id: ['source'] }),
    recentActivity: dashboardKeys.recentActivity(30),
    savingsRate: dashboardKeys.savingsRate(),
    budgets: budgetKeys.latestUtilizations(),
    insightsMerchants,
    merchantLookup: lookup,
    accountCashFlow: accountKeys.cashFlow('source', 3),
    accountSpending: accountKeys.spendingBreakdown('source', 'MTD'),
    otherAccountCashFlow: accountKeys.cashFlow('unrelated', 3),
  }
  const balances = {
    accountDetail: accountKeys.detail('source'),
    accountSnapshots: accountKeys.snapshots('source', { fromDate: '2026-09-01' }),
    dashboardNetWorth: dashboardKeys.netWorth(30),
    insightsNetWorth: insightsKeys.netWorth('2026-09-01', '2026-09-30'),
    credit: dashboardKeys.credit(),
  }

  /** Reads whether each of the keys is marked stale, by its name */
  function staleness(keys: Record<string, readonly unknown[]>): Record<string, boolean | undefined> {
    return Object.fromEntries(
      Object.entries(keys).map(([name, key]) => [name, queryClient.getQueryState(key)?.isInvalidated]),
    )
  }

  it('refreshes every view that counts parts by category, merchant or account, and only the changed account', () => {
    for (const key of [...Object.values(fresh), ...Object.values(balances)]) queryClient.setQueryData(key, {})

    invalidatePatchedTransactionData(queryClient, { parts }, ['source'])

    expect(staleness(fresh)).toEqual({
      list: true,
      detail: true,
      overview: true,
      recentActivity: true,
      savingsRate: true,
      budgets: true,
      insightsMerchants: true,
      merchantLookup: true,
      accountCashFlow: true,
      accountSpending: true,
      otherAccountCashFlow: false,
    })
  })

  it('leaves the balances alone, since a split moves no money', () => {
    for (const key of Object.values(balances)) queryClient.setQueryData(key, {})

    invalidatePatchedTransactionData(queryClient, { parts }, ['source'])

    expect(staleness(balances)).toEqual({
      accountDetail: false,
      accountSnapshots: false,
      dashboardNetWorth: false,
      insightsNetWorth: false,
      credit: false,
    })
  })

  it('refreshes the same views when the edit removes the split with an empty list of parts', () => {
    for (const key of Object.values(fresh)) queryClient.setQueryData(key, {})

    invalidatePatchedTransactionData(queryClient, { parts: [] }, ['source'])

    expect(staleness(fresh)).toMatchObject({
      list: true,
      overview: true,
      insightsMerchants: true,
      accountCashFlow: true,
    })
  })
})
