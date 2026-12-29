import { useCallback } from 'react'
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import {
  invalidateActionStatuses,
  invalidateBankReviewItems,
  invalidateInsightsMerchants,
  invalidateMerchantLookupPages,
  invalidateTransactions,
  invalidateTransactionOverview,
} from '@/api/cache/invalidation'
import { uniqueIds } from '@/api/cache/invalidation/types'
import { runWithMinimumPendingTime } from '@/api/utils/mutationFeedback'
import { transactionKeys, transactionOverviewKeys } from '@/api/cache/queryKeys'
import {
  findCachedTransaction,
  findCachedTransactions,
  invalidateBulkUpdatedTransactionData,
  invalidateFinancialTransactionData,
  invalidatePatchedTransactionData,
  invalidateReviewOfEditedBankTransactions,
  invalidateTransactionAccountData,
  readBulkEditAsPatch,
  removeTransactionsFromLists,
} from '@/api/cache/updates/transactions'
import {
  bulkDeleteTransactions,
  bulkUpdateTransactions,
  createTransaction,
  deleteTransaction,
  fetchRefundLinkCandidates,
  fetchTransaction,
  fetchTransactionPage,
  fetchTransactions,
  fetchSelectedTransactionsCsv,
  fetchTransactionsCsv,
  fetchTransactionsOverview,
  linkRefund,
  unlinkRefund,
  updateTransaction,
} from '@/api/transactions/requests'
import type {
  ExportTransactionsRequest,
  LinkCandidateFilters,
  OverviewFilters,
  TransactionFilters,
  UpdateTransactionPayload,
} from '@/api/transactions/types'
import { getFxAwareStaleTime } from '@/api/shared/fxCache'
import { runTrackedExport, type ExportTracking } from '@/api/shared/exportParts'
import { useAuth } from '@/hooks/useAuth'

const TRANSACTION_OVERVIEW_FX_STALE_TIME_MS = 10 * 60 * 1000

/**
 * Reads transactions for non-infinite consumers such as selectors
 */
export function useTransactions(filters: TransactionFilters = {}) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: transactionKeys.list(filters as Record<string, unknown>),
    queryFn: ({ signal }) => fetchTransactions(filters, signal),
    enabled: !!accessToken,
    staleTime: 10 * 60 * 1000,
  })
}

/**
 * Reads transaction list pages for the transactions screen
 */
export function useInfiniteTransactions(filters: Omit<TransactionFilters, 'limit' | 'offset'> = {}, pageSize = 15) {
  const { accessToken } = useAuth()
  return useInfiniteQuery({
    queryKey: transactionKeys.infinite(filters as Record<string, unknown>, pageSize),
    queryFn: ({ pageParam, signal }) => fetchTransactionPage(filters, pageSize, pageParam, signal),
    initialPageParam: 0,

    // A short page means the backend has no next page
    getNextPageParam: (lastPage, allPages) => (lastPage.length < pageSize ? undefined : allPages.length * pageSize),
    enabled: !!accessToken,
    staleTime: 10 * 60 * 1000,
  })
}

/**
 * Reads transaction overview metrics for the top-band cards
 */
export function useTransactionsOverview(filters: OverviewFilters = {}, { enabled = true } = {}) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: transactionOverviewKeys.detail(filters as Record<string, unknown>),
    queryFn: ({ signal }) => fetchTransactionsOverview(filters, signal),
    enabled: !!accessToken && enabled,
    staleTime: getFxAwareStaleTime(TRANSACTION_OVERVIEW_FX_STALE_TIME_MS),
  })
}

// A transaction opened on its own is served from cache for this long before a refetch, since the
// only edits that matter are the ones made in this tab, which invalidate the detail themselves
const TRANSACTION_DETAIL_STALE_TIME_MS = 10 * 60 * 1000

/**
 * Reads one transaction by id, for showing the other side of a refund link. Stays idle until an id is given
 */
export function useTransaction(transactionId: string | null | undefined) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: transactionKeys.detail(transactionId ?? undefined),
    queryFn: ({ signal }) => fetchTransaction(transactionId as string, signal),
    enabled: !!accessToken && !!transactionId,
    staleTime: TRANSACTION_DETAIL_STALE_TIME_MS,
  })
}

/**
 * Reads several transactions by id through the same cache entries as `useTransaction`, in the order
 * given, with undefined for one that has not loaded yet
 */
export function useTransactionsById(transactionIds: readonly string[]) {
  const { accessToken } = useAuth()
  return useQueries({
    queries: transactionIds.map((transactionId) => transactionDetailQuery(transactionId, accessToken)),
    combine: (results) => results.map((result) => result.data),
  })
}

/**
 * Whether reading any of these transactions failed with nothing loaded to show, through the same cache entries as
 * `useTransactionsById`, so a total worked out from them can say it won't arrive rather than wait for it
 */
export function useTransactionsLoadFailed(transactionIds: readonly string[]) {
  const { accessToken } = useAuth()
  return useQueries({
    queries: transactionIds.map((transactionId) => transactionDetailQuery(transactionId, accessToken)),
    combine: (results) => results.some((result) => result.isError && !result.data),
  })
}

function transactionDetailQuery(transactionId: string, accessToken: string | null | undefined) {
  return {
    queryKey: transactionKeys.detail(transactionId),
    queryFn: ({ signal }: { signal: AbortSignal }) => fetchTransaction(transactionId, signal),
    enabled: !!accessToken,
    staleTime: TRANSACTION_DETAIL_STALE_TIME_MS,
  }
}

/**
 * Reads the transactions one can be linked to as a refund or as the expense it refunds. Stays idle
 * until a transaction is given, and keeps the previous result on screen while a search is typed
 */
export function useRefundLinkCandidates(
  transactionId: string | null | undefined,
  searchText: string,
  filters: LinkCandidateFilters,
) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: transactionKeys.refundLinkCandidates(transactionId ?? undefined, searchText, filters),
    queryFn: ({ signal }) => fetchRefundLinkCandidates(transactionId as string, searchText, filters, signal),
    enabled: !!accessToken && !!transactionId,
    placeholderData: keepPreviousData,
  })
}

/**
 * Links an existing transaction as the refund of an expense, then refreshes every list and detail
 * showing either
 */
export function useLinkRefund() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ refundId, originalId }: { refundId: string; originalId: string }) =>
      linkRefund(refundId, originalId),
    onSuccess: () => invalidateTransactions(queryClient),
  })
}

/**
 * Removes the link between a refund and its expense, then refreshes every list and detail showing it
 */
export function useUnlinkRefund() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: unlinkRefund,
    onSuccess: () => invalidateTransactions(queryClient),
  })
}

/**
 * Loads a single transaction by id through the query cache, for opening one that is not already
 * sitting in a loaded list page
 */
export function useLoadTransaction() {
  const queryClient = useQueryClient()
  return useCallback(
    (transactionId: string) =>
      queryClient.fetchQuery({
        queryKey: transactionKeys.detail(transactionId),
        queryFn: ({ signal }) => fetchTransaction(transactionId, signal),
        staleTime: TRANSACTION_DETAIL_STALE_TIME_MS,
      }),
    [queryClient],
  )
}

interface UseCreateTransactionOptions {
  deferAccountInvalidation?: boolean
  // Holds the transactions-page list and overview refreshes so the caller can flush them once, when a
  // create modal is dismissed, instead of refetching the page behind it on every save
  deferTransactionInvalidation?: boolean
}

/**
 * Creates transactions and refreshes every aggregate view that consumes transaction activity
 */
export function useCreateTransaction({
  deferAccountInvalidation = false,
  deferTransactionInvalidation = false,
}: UseCreateTransactionOptions = {}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: createTransaction,
    onSuccess: (transaction) => {
      const accountIds = [transaction.account_id]

      // Asked again even while the rest waits for the window to close, since the next press may be refused
      invalidateActionStatuses(queryClient)
      if (!deferTransactionInvalidation) invalidateTransactions(queryClient)
      invalidateFinancialTransactionData(queryClient, accountIds, {
        deferAccountInvalidation,
        deferTransactionOverview: deferTransactionInvalidation,
        deferMerchantLookupInvalidation: deferTransactionInvalidation,
      })
      invalidateInsightsMerchants(queryClient)
    },
  })
}

/**
 * Invalidates the transactions list, its overview, account data and affected credit data,
 * for flushing a session of created transactions that deferred its own invalidation
 */
export function useRefreshCreatedTransactions() {
  const queryClient = useQueryClient()
  return useCallback(
    (accountIds: string[]) => {
      invalidateTransactions(queryClient)
      invalidateTransactionOverview(queryClient)
      invalidateMerchantLookupPages(queryClient)
      invalidateTransactionAccountData(queryClient, accountIds, { refetchAccountList: true })
    },
    [queryClient],
  )
}

/**
 * Updates transactions and invalidates only the views affected by changed fields
 */
export function useUpdateTransaction({ minimumPendingMs = 0 }: { minimumPendingMs?: number } = {}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: Parameters<typeof updateTransaction>[0]) =>
      runWithMinimumPendingTime(minimumPendingMs, () => updateTransaction(payload)),
    onMutate: ({ id }: { id: string; patch: UpdateTransactionPayload }) => ({
      previousTransaction: findCachedTransaction(queryClient, id),
    }),
    onSuccess: (updated, { patch }, context) => {
      const accountIds = uniqueIds([context?.previousTransaction?.account_id, updated.account_id])
      invalidatePatchedTransactionData(queryClient, patch, accountIds)

      // A move out of its account drops the bank record, so the answer has no bank source and only
      // the cached copy says where it came from, while the answer alone says so for an uncached row
      invalidateReviewOfEditedBankTransactions(queryClient, [context?.previousTransaction, updated], patch)
    },
  })
}

/**
 * Applies one set of details across several transactions and refreshes the views those fields feed
 */
export function useBulkUpdateTransactions({ minimumPendingMs = 0 }: { minimumPendingMs?: number } = {}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: Parameters<typeof bulkUpdateTransactions>[0]) =>
      runWithMinimumPendingTime(minimumPendingMs, () => bulkUpdateTransactions(payload)),
    onMutate: (payload: Parameters<typeof bulkUpdateTransactions>[0]) => ({
      editedTransactions: findCachedTransactions(queryClient, payload.transaction_ids),
    }),
    onSuccess: (result, payload, context) => {
      invalidateBulkUpdatedTransactionData(queryClient, payload, result.affected_account_ids)
      invalidateReviewOfEditedBankTransactions(
        queryClient,
        context?.editedTransactions ?? [],
        readBulkEditAsPatch(payload),
      )
    },
  })
}

/**
 * Removes a deleted transaction from the cached lists and refreshes the aggregate views it fed, and the
 * review inbox when it came from the bank, split out so the caller can defer it until the modal has
 * dismissed and the row can animate out in view
 */
export function applyTransactionDeletion(
  queryClient: QueryClient,
  transactionId: string,
  accountId: string | undefined,
) {
  applyTransactionsDeletion(queryClient, [transactionId], uniqueIds([accountId]))
}

/**
 * Removes deleted transactions from the cached lists and refreshes the aggregate views of the
 * accounts they were in, once for the whole set, and the review inbox when any of them came from
 * the bank, since any item waiting about it goes too
 */
function applyTransactionsDeletion(queryClient: QueryClient, transactionIds: string[], accountIds: string[]) {
  // Read from the cache before the rows are removed from it. A linked transaction deleted along with
  // the ones picked may never have been loaded, so one the cache doesn't hold may have come from the bank
  const deleted = findCachedTransactions(queryClient, transactionIds)
  if (deleted.some((transaction) => !transaction || transaction.bank_source)) invalidateBankReviewItems(queryClient)
  removeTransactionsFromLists(queryClient, transactionIds)
  invalidateTransactions(queryClient)
  invalidateFinancialTransactionData(queryClient, accountIds)
  invalidateInsightsMerchants(queryClient)
}

/**
 * Deletes transactions and refreshes all aggregate views affected by removed activity, holding the
 * cache removal for the caller when deferRemoval is set so the row stays until the modal dismisses
 */
export function useDeleteTransaction({
  minimumPendingMs = 0,
  deferRemoval = false,
}: { minimumPendingMs?: number; deferRemoval?: boolean } = {}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => runWithMinimumPendingTime(minimumPendingMs, () => deleteTransaction(id)),
    onMutate: (id) => ({
      deletedTransaction: findCachedTransaction(queryClient, id),
    }),
    onSuccess: (_data, id, context) => {
      if (deferRemoval) return
      applyTransactionDeletion(queryClient, id, context?.deletedTransaction?.account_id)
    },
  })
}

/**
 * Downloads the chosen transactions, or those matching the list's filters, as a CSV file, which changes nothing the
 * app caches, so it updates and invalidates nothing
 */
export function useExportTransactions({ minimumPendingMs = 0 }: { minimumPendingMs?: number } = {}) {
  return useMutation({
    mutationFn: ({ request, tracking }: { request: ExportTransactionsRequest; tracking: ExportTracking }) =>
      runTrackedExport(minimumPendingMs, tracking, () =>
        'transactionIds' in request
          ? fetchSelectedTransactionsCsv(request.transactionIds, tracking.signal, tracking.onProgress)
          : fetchTransactionsCsv(request.filters, tracking.signal, tracking.onProgress),
      ),
  })
}

/**
 * Deletes several transactions in one request, then drops them from the cached lists and refreshes
 * the aggregate views of the accounts they were in, once for the whole set
 */
export function useBulkDeleteTransactions({
  minimumPendingMs = 0,
  deferRemoval = false,
}: { minimumPendingMs?: number; deferRemoval?: boolean } = {}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ transactionIds, linkedIds = [] }: BulkDeleteVariables) =>
      runWithMinimumPendingTime(minimumPendingMs, () => bulkDeleteTransactions([...transactionIds, ...linkedIds])),
    onSuccess: (result, { transactionIds, linkedIds = [] }) => {
      if (deferRemoval) return
      applyTransactionsDeletion(queryClient, [...transactionIds, ...linkedIds], result.affected_account_ids)
    },
  })
}

/**
 * What a bulk delete is asked to remove. The linked ids are the linked transactions the user chose
 * to delete too, sent with the rest so only what the dialog showed is deleted
 */
export interface BulkDeleteVariables {
  transactionIds: string[]
  linkedIds?: string[]
}

/**
 * Removes deleted transactions from the cached lists and refreshes the aggregate views of the
 * accounts they were in, split out so a caller that deferred the removal can run it later
 */
export function applyBulkTransactionDeletion(queryClient: QueryClient, transactionIds: string[], accountIds: string[]) {
  applyTransactionsDeletion(queryClient, transactionIds, accountIds)
}
