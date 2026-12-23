import { useEffect, useMemo, useRef } from 'react'
import {
  mutationOptions,
  queryOptions,
  skipToken,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { BANK_DISCOVERY_POLL_MS } from '@/api/bank-sync/constants'
import {
  getBankConnectionsPollInterval,
  getBankLinksPollInterval,
  getBankLinksRefetchOnReturn,
  getBankLinksStaleTime,
  isRefusedRead,
} from '@/api/bank-sync/polling'
import {
  addReviewItem,
  applyRulesToReviewItems,
  approveAllReviewItems,
  bulkAddReviewItems,
  bulkApproveReviewItems,
  bulkDismissReviewItems,
  claimCredential,
  createBankLink,
  deleteBankConnection,
  deleteBankLink,
  dismissCutOffDay,
  dismissHistoryReminder,
  setBankReportsOwedAsPositive,
  fetchAccountBankStatus,
  fetchAccountSetup,
  fetchBankHolds,
  fetchBankConnections,
  fetchConnectionBalanceMatches,
  fetchBankLinks,
  fetchBankProviders,
  fetchDiscoveredBankAccounts,
  fetchImportRange,
  fetchPendingBankTransactions,
  importBankRange,
  fetchReviewBacklogs,
  fetchReviewPage,
  finishBankAuthorization,
  reconnectBankConnection,
  recordBalanceMatch,
  recordConnectionBalanceMatches,
  setUpAccounts,
  startBankAuthorization,
  resolveReviewItem,
  restoreBankValue,
  syncBankLink,
  updateBankConnection,
  type ReviewResolution,
} from '@/api/bank-sync/requests'
import type {
  AccountBankStatus,
  BankLink,
  BankProviderId,
  BankReviewItem,
  ImportBankRangePayload,
} from '@/api/bank-sync/types'
import { invalidateAccountBankLink, invalidateBankLinks, invalidateBankSyncStatus } from '@/api/cache/invalidation'
import { bankSyncKeys } from '@/api/cache/queryKeys'
import {
  applyAccountBankStatus,
  applyApproveAllOutcome,
  applyBankLinkChanges,
  applyBulkReviewOutcome,
  applyConnectionBalanceMatches,
  applyLedgerReviewOutcome,
  applyRecordedBalanceMatch,
  applyRefusedReviewDecision,
  applyRestoredBankValue,
  applyReviewDecision,
  applyRulesOutcome,
  putCachedBankLink,
  refreshAfterAccountSetup,
  refreshBankLinkState,
  replaceCachedBankConnection,
} from '@/api/cache/updates/bankSync'
import { runWithMinimumPendingTime } from '@/api/utils/mutationFeedback'
import { useAuth } from '@/hooks/useAuth'
import { isCacheValidationHeld, subscribeToCacheValidationRelease } from '@/hooks/useCacheValidation'
import { ACTION_LOADING_MIN_MS } from '@/utils/timing'

// The resolutions that change a ledger transaction, while the rest only settle the review item
const LEDGER_WRITING_RESOLUTIONS: ReadonlySet<ReviewResolution> = new Set(['accept-change', 'remove-from-ledger'])

// Bank data changes outside any request this window makes, so a screen that opens reads it again
// rather than trusting a copy the worker may have moved on from
const BANK_DATA_STALE_TIME_MS = 0

// The app's own default, kept for a link read that failed on the way rather than being refused
const LINKS_READ_RETRIES = 1

/**
 * Reads the deployment's bank providers and whether the user may link
 *
 * @param enabled - False to make no read, for a screen that reads ahead only while a dialogue is open
 */
export function useBankProviders({ enabled = true }: { enabled?: boolean } = {}) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: bankSyncKeys.providers(),
    queryFn: ({ signal }) => fetchBankProviders(signal),
    enabled: !!accessToken && enabled,
    staleTime: BANK_DATA_STALE_TIME_MS,
  })
}

/**
 * Reads the user's connections, checking back while one is waiting on a listing of its bank accounts,
 * and for a while after a claim the app didn't answer
 *
 * @param claimUnansweredAt - When a claim from this screen last ended without the app's answer, in
 * epoch milliseconds
 * @param enabled - False to make no read, for a screen that needs the connections only where bank sync is offered
 */
export function useBankConnections({
  claimUnansweredAt = null,
  enabled = true,
}: { claimUnansweredAt?: number | null; enabled?: boolean } = {}) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: bankSyncKeys.connections(),
    queryFn: ({ signal }) => fetchBankConnections(signal),
    enabled: !!accessToken && enabled,
    staleTime: BANK_DATA_STALE_TIME_MS,
    refetchInterval: (query) => getBankConnectionsPollInterval(query.state.data, claimUnansweredAt, Date.now()),
  })
}

/**
 * Reads the bank accounts a connection returns for the account being linked, checking back while a
 * fresh listing runs so a bank just added at the provider appears without reopening the flow
 */
export function useDiscoveredBankAccounts(connectionId: string | null, accountId: string) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: bankSyncKeys.discoveredAccounts(connectionId, accountId),
    queryFn: ({ signal }) => fetchDiscoveredBankAccounts(connectionId ?? '', accountId, signal),
    enabled: !!accessToken && connectionId !== null,
    staleTime: BANK_DATA_STALE_TIME_MS,
    refetchInterval: (query) => (query.state.data?.discovery_pending ? BANK_DISCOVERY_POLL_MS : false),
  })
}

/**
 * Reads the bank accounts on a connection that no account follows yet, checking back while a listing
 * runs so the table fills in without being reopened
 *
 * @param connectionId - Null to make no read, while the table is closed
 */
export function useAccountSetup(connectionId: string | null) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: bankSyncKeys.accountSetup(connectionId ?? ''),
    queryFn: ({ signal }) => fetchAccountSetup(connectionId ?? '', signal),
    enabled: !!accessToken && connectionId !== null,
    staleTime: BANK_DATA_STALE_TIME_MS,
    refetchInterval: (query) => (query.state.data?.discovery_pending ? BANK_DISCOVERY_POLL_MS : false),
  })
}

/**
 * How Set up accounts runs. Any outcome reads the connection and what is left again: a refusal can mean
 * the list moved on, and a save whose answer was lost may still have gone through. Only a success waits
 * for those reads, so its toast lands with them, while a failure shows its message at once
 */
export function setUpAccountsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: Parameters<typeof setUpAccounts>[0]) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => setUpAccounts(payload)),
    onSuccess: (connection) => {
      replaceCachedBankConnection(queryClient, connection)
      return refreshAfterAccountSetup(queryClient, connection.id)
    },
    onError: (_error, { connectionId }) => {
      void refreshAfterAccountSetup(queryClient, connectionId)
    },
  })
}

export function useSetUpAccounts() {
  const queryClient = useQueryClient()
  return useMutation(setUpAccountsMutationOptions(queryClient))
}

/**
 * Reads the accounts linked through a connection whose balance differs from their bank's, checking back
 * while one is still importing so it can be matched without reopening the list
 *
 * @param connectionId - Null to make no read
 */
export function useConnectionBalanceMatches(connectionId: string | null) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: bankSyncKeys.balanceMatches(connectionId ?? ''),
    queryFn: ({ signal }) => fetchConnectionBalanceMatches(connectionId ?? '', signal),
    enabled: !!accessToken && connectionId !== null,
    staleTime: BANK_DATA_STALE_TIME_MS,
    refetchInterval: (query) =>
      query.state.data?.some((match) => match.blocked_reason === 'importing') ? BANK_DISCOVERY_POLL_MS : false,
  })
}

/**
 * How Match balances runs. The answer is what is left to match. A refusal means an amount shown is out
 * of date, so the list is read again
 */
export function recordConnectionBalanceMatchesMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: Parameters<typeof recordConnectionBalanceMatches>[0]) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => recordConnectionBalanceMatches(payload)),
    onSuccess: (left, { connectionId, matches }) =>
      applyConnectionBalanceMatches(
        queryClient,
        connectionId,
        matches.map((match) => match.account_id),
        left,
      ),
    onError: (_error, { connectionId }) => {
      void queryClient.invalidateQueries({ queryKey: bankSyncKeys.balanceMatches(connectionId) })
    },
  })
}

export function useRecordConnectionBalanceMatches() {
  const queryClient = useQueryClient()
  return useMutation(recordConnectionBalanceMatchesMutationOptions(queryClient))
}

/**
 * How every reader reads the link list
 *
 * The list stays fresh until the next poll would read it, so a screen opening between polls takes
 * the polled copy. A read the server refuses is not asked again, neither straight away nor by the
 * next screen to open, so a server without the route answers one request rather than one for every
 * screen
 */
export const bankLinksQueryOptions = queryOptions({
  queryKey: bankSyncKeys.links(),
  queryFn: ({ signal }) => fetchBankLinks(signal),
  staleTime: (query) => getBankLinksStaleTime(query.state.data),
  retry: (failureCount, error) => !isRefusedRead(error) && failureCount < LINKS_READ_RETRIES,
  retryOnMount: false,
})

/**
 * How the heartbeat reads the link list: on the poll's timer while the tab is in view, and not while
 * it is in the background, since nothing the user sees needs it there. Coming back to the tab reads the
 * list at once, so a sync or import that moved on meanwhile shows without waiting for the next tick
 */
export const bankLinksHeartbeatQueryOptions = queryOptions({
  ...bankLinksQueryOptions,
  refetchInterval: (query) => getBankLinksPollInterval(query.state.data, query.state.error),
  refetchOnWindowFocus: (query) => getBankLinksRefetchOnReturn(query.state.data, query.state.error),
})

/**
 * Reads every link with its status
 *
 * Only the heartbeat in the signed-in shell polls, so the list is read on one timer however many
 * screens show it. Every other reader takes what that timer keeps current
 */
export function useBankLinks({ poll = false, enabled = true }: { poll?: boolean; enabled?: boolean } = {}) {
  const { accessToken } = useAuth()
  return useQuery({
    ...(poll ? bankLinksHeartbeatQueryOptions : bankLinksQueryOptions),
    enabled: enabled && !!accessToken,
  })
}

/**
 * Returns the link for each account, keyed by account id
 */
export function useBankLinksByAccount(): Map<string, BankLink> {
  const { data } = useBankLinks()
  return useMemo(() => new Map((data ?? []).map((link) => [link.account_id, link])), [data])
}

/**
 * Keeps bank sync status current for the signed-in user, from the app shell
 *
 * The one reader that polls the link list while the tab is in view: quickly while one of the user's
 * syncs or imports runs, slowly while any link exists, and not at all without links. A tab in the
 * background stops polling, and coming back to it reads the list at once, so a finished sync never
 * sticks on Syncing. Each change it reads refreshes whatever the worker made stale, and a link that
 * brought in data refreshes the review inbox, the pending strip and the transaction lists
 *
 * While a dialogue holds the checks for changes made elsewhere, such as Add Transaction adding its
 * creates to the balance it loaded, those refreshes wait for it to close and then run once, since a
 * balance reloaded under it would count its creates twice
 */
export function useBankSyncHeartbeat(enabled: boolean) {
  const queryClient = useQueryClient()
  const { data: links } = useBankLinks({ poll: true, enabled })
  const previous = useRef(links)

  useEffect(() => {
    const refresh = () => {
      const before = previous.current
      previous.current = links
      applyBankLinkChanges(queryClient, before, links)
    }
    if (!isCacheValidationHeld()) refresh()
    return subscribeToCacheValidationRelease(refresh)
  }, [links, queryClient])
}

/**
 * Reads one of the user's own personal accounts' link. It needs no poll of its own: the app shell's
 * poll of the link list reads the same link at the same pace, and again on coming back to the tab,
 * and refreshes this read whenever the link changes. Pass `enabled` false for any other account.
 * The server refuses those
 */
export function useAccountBankStatus(accountId: string, enabled: boolean) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: bankSyncKeys.accountStatus(accountId),
    queryFn: ({ signal }) => fetchAccountBankStatus(accountId, signal),
    enabled: enabled && !!accessToken,
    staleTime: BANK_DATA_STALE_TIME_MS,
  })
}

/**
 * The days an account can import from through a provider, read once the provider is known
 */
export function useImportRange(accountId: string, provider: BankProviderId | null, enabled: boolean) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: bankSyncKeys.importRange(accountId, provider),
    queryFn: provider ? ({ signal }) => fetchImportRange(accountId, provider, signal) : skipToken,
    enabled: !!accessToken && enabled,
    staleTime: BANK_DATA_STALE_TIME_MS,
  })
}

/**
 * Reads the review inbox a page at a time, newest first, for some accounts or for all of them
 */
export function useReviewItems(accountIds: string[] | undefined, enabled = true) {
  const { accessToken } = useAuth()
  return useInfiniteQuery({
    queryKey: bankSyncKeys.reviewItems(accountIds),
    queryFn: ({ pageParam, signal }) => fetchReviewPage({ accountIds, cursor: pageParam }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.next_cursor,
    enabled: !!accessToken && enabled,
    staleTime: BANK_DATA_STALE_TIME_MS,
  })
}

/**
 * Reads how many new items wait on each account, and whether its sync is paused or warned for
 * them, for some accounts or for all of them
 */
export function useReviewBacklogs(accountIds: string[] | undefined, enabled = true) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: bankSyncKeys.reviewBacklogs(accountIds),
    queryFn: ({ signal }) => fetchReviewBacklogs(accountIds, signal),
    enabled: !!accessToken && enabled,
    staleTime: BANK_DATA_STALE_TIME_MS,
  })
}

/**
 * Reads the transactions the bank hasn't posted yet, for some accounts or for all of them
 */
export function usePendingBankTransactions(accountIds: string[] | undefined, enabled = true) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: bankSyncKeys.pending(accountIds),
    queryFn: ({ signal }) => fetchPendingBankTransactions(accountIds, signal),
    enabled: !!accessToken && enabled,
    staleTime: BANK_DATA_STALE_TIME_MS,
  })
}

/**
 * Reads the bank records of no amount that haven't been dismissed, for some accounts or for all of them
 */
export function useBankHolds(accountIds: string[] | undefined, enabled = true) {
  const { accessToken } = useAuth()
  return useQuery({
    queryKey: bankSyncKeys.holds(accountIds),
    queryFn: ({ signal }) => fetchBankHolds(accountIds, signal),
    enabled: !!accessToken && enabled,
    staleTime: BANK_DATA_STALE_TIME_MS,
  })
}

/**
 * Sends a credential even while the browser reports being offline, so a request that cannot go
 * fails at once with a message rather than waiting, with its Cancel held, for a connection
 *
 * A failed claim reads the connections again too, since the server carries on with one whose own
 * answer never reached the browser and may have saved its connection, and a credential refused as
 * used may have been saved by an earlier try whose answer was lost
 */
export function claimCredentialMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: Parameters<typeof claimCredential>[0]) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => claimCredential(payload)),
    networkMode: 'always',
    onSettled: () => invalidateBankSyncStatus(queryClient),
  })
}

export function useClaimCredential() {
  const queryClient = useQueryClient()
  return useMutation(claimCredentialMutationOptions(queryClient))
}

/**
 * Sends a new credential the way a claim does, failing at once while offline
 *
 * A failed reconnect reads the connection again too, since the server may have reconnected it
 * though its answer never reached the browser. Only a success waits for those reads, so its toast
 * lands with the section, while a failure shows its message and frees Cancel at once
 */
export function reconnectBankConnectionMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: Parameters<typeof reconnectBankConnection>[0]) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => reconnectBankConnection(payload)),
    networkMode: 'always',
    onSuccess: () => refreshBankLinkState(queryClient),
    onError: () => {
      void refreshBankLinkState(queryClient)
    },
  })
}

export function useReconnectBankConnection() {
  const queryClient = useQueryClient()
  return useMutation(reconnectBankConnectionMutationOptions(queryClient))
}

/**
 * Starts the sign-in at the bank, failing at once while offline. It saves nothing, so no list is read
 * again, and the page leaves for the bank on success
 */
export function useStartBankAuthorization() {
  return useMutation({
    mutationFn: (payload: Parameters<typeof startBankAuthorization>[0]) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => startBankAuthorization(payload)),
    networkMode: 'always',
  })
}

/**
 * Finishes the sign-in with what the bank returned. Like a claim, it reads the connections again
 * however it ends, since the server may have saved one though its answer never reached the browser
 */
export function useFinishBankAuthorization() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: finishBankAuthorization,
    networkMode: 'always',
    onSettled: () => refreshBankLinkState(queryClient),
  })
}

/**
 * Puts the renamed connection in the list at once, so the old name never shows while the list is
 * read again
 */
export function renameBankConnectionMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: Parameters<typeof updateBankConnection>[0]) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => updateBankConnection(payload)),
    onSuccess: (connection) => {
      replaceCachedBankConnection(queryClient, connection)
      invalidateBankSyncStatus(queryClient)
    },
  })
}

export function useRenameBankConnection() {
  const queryClient = useQueryClient()
  return useMutation(renameBankConnectionMutationOptions(queryClient))
}

export function useDisconnectBankConnection() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (connectionId: string) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => deleteBankConnection(connectionId)),
    onSuccess: () => refreshBankLinkState(queryClient),
  })
}

export function useLinkBankAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: Parameters<typeof createBankLink>[0]) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => createBankLink(payload)),
    onSuccess: () => refreshBankLinkState(queryClient),
  })
}

export function useUnlinkBankAccount() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (accountId: string) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => deleteBankLink(accountId)),
    onSuccess: () => refreshBankLinkState(queryClient),
  })
}

/**
 * Settles once the cached link list, as the heartbeat keeps it, shows that a worker has started the
 * account's requested sync, or that the account is no longer linked. In a tab in the background that
 * is the read made on coming back to it
 */
function waitForSyncStart(queryClient: QueryClient, accountId: string): Promise<void> {
  const started = () =>
    !queryClient.getQueryData<BankLink[]>(bankSyncKeys.links())?.find((link) => link.account_id === accountId)?.sync
      .sync_requested
  if (started()) return Promise.resolve()

  return new Promise((resolve) => {
    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      if (!started()) return
      unsubscribe()
      resolve()
    })
  })
}

/**
 * How Sync now runs. The server queues the sync and answers with the link marked as requested, in the
 * state it had, since the link reads as Syncing only once a worker runs the sync. The answer goes
 * straight into the cached list, even one read before the link was made. That takes the poll to its
 * fast pace without waiting to read the list again, and the request settles once a read of the list
 * shows a worker started the sync: the poll's, or in a tab in the background the read made on coming
 * back to it, so a button pending on it says the sync is starting until then. While the import waits
 * for the user's other accounts to join it, the same press starts the import at once, and the answer,
 * which no longer waits to start, takes the reminder away without waiting for the next poll. A refusal means the
 * status shown is out of date, so the list is read again instead
 */
export function syncBankAccountMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (accountId: string) => {
      const link = await runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => syncBankLink(accountId))
      putCachedBankLink(queryClient, link)
      await waitForSyncStart(queryClient, accountId)
      return link
    },
    onError: () => invalidateBankLinks(queryClient),
    onSettled: () => invalidateBankSyncStatus(queryClient),
  })
}

export function useSyncBankAccount() {
  const queryClient = useQueryClient()
  return useMutation(syncBankAccountMutationOptions(queryClient))
}

/**
 * How a date range import starts. The server answers with the link importing the range. The answer
 * goes straight into the cached list so the poll takes its fast pace, and the account's own link is
 * read again for its section. A refusal means the status shown is out of date, so both are read again
 */
export function importBankRangeMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: ImportBankRangePayload) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => importBankRange(payload)),
    onSuccess: (link) => {
      putCachedBankLink(queryClient, link)
      invalidateAccountBankLink(queryClient, link.account_id)
    },
    onError: (_error, { accountId }) => invalidateAccountBankLink(queryClient, accountId),
    onSettled: () => invalidateBankSyncStatus(queryClient),
  })
}

export function useImportBankRange() {
  const queryClient = useQueryClient()
  return useMutation(importBankRangeMutationOptions(queryClient))
}

/**
 * How a change to an account's bank link in the Bank link section runs, such as a reminder's ✕ or the
 * switch that reads a card's bank balance the other way round. The account's bank link the server
 * answers with replaces the one shown, so a reminder folds away or a newer one raised meanwhile shows,
 * and the balance follows the switch. A failure reads the account's bank link again, so what is shown is
 * the server's
 */
export function bankLinkChangeMutationOptions<Payload extends { accountId: string }>(
  queryClient: QueryClient,
  change: (payload: Payload) => Promise<AccountBankStatus>,
) {
  return mutationOptions({
    mutationFn: (payload: Payload) => runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => change(payload)),
    onSuccess: (status) => applyAccountBankStatus(queryClient, status),
    onError: (_error, { accountId }) => invalidateAccountBankLink(queryClient, accountId),
  })
}

export function useDismissHistoryReminder() {
  const queryClient = useQueryClient()
  return useMutation(bankLinkChangeMutationOptions(queryClient, dismissHistoryReminder))
}

export function useDismissCutOffDay() {
  const queryClient = useQueryClient()
  return useMutation(bankLinkChangeMutationOptions(queryClient, dismissCutOffDay))
}

export function useSetBankReportsOwedAsPositive() {
  const queryClient = useQueryClient()
  return useMutation(bankLinkChangeMutationOptions(queryClient, setBankReportsOwedAsPositive))
}

/**
 * How Record adjustment runs. The account's bank link the server answers with shows the difference
 * left, folding the offer away when none is. A refusal means the offer shown is out of date, so the
 * account's bank link and the link list are read again
 */
export function recordBalanceMatchMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: Parameters<typeof recordBalanceMatch>[0]) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => recordBalanceMatch(payload)),
    onSuccess: (status) => applyRecordedBalanceMatch(queryClient, status),
    onError: (_error, { accountId }) => invalidateAccountBankLink(queryClient, accountId),
  })
}

export function useRecordBalanceMatch() {
  const queryClient = useQueryClient()
  return useMutation(recordBalanceMatchMutationOptions(queryClient))
}

/**
 * How Add to ledger runs. A refusal reads the inbox again, since the item may have been decided
 * elsewhere or withdrawn by the bank since it was read
 */
export function addReviewItemMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: Parameters<typeof addReviewItem>[0]) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => addReviewItem(payload)),
    onSuccess: (transaction, { itemId }) =>
      applyLedgerReviewOutcome(queryClient, [transaction.account_id], (item) => item.id === itemId),
    onError: () => applyRefusedReviewDecision(queryClient),
  })
}

export function useAddReviewItem() {
  const queryClient = useQueryClient()
  return useMutation(addReviewItemMutationOptions(queryClient))
}

/**
 * How a review item is settled without being added: a new item dismissed, or a correction or removal
 * decided. A refusal reads the inbox again, as one of Add to ledger does
 */
export function resolveReviewItemMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: Parameters<typeof resolveReviewItem>[0] & { accountId: string }) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => resolveReviewItem(payload)),
    onSuccess: (transaction, { accountId, itemId, resolution }) => {
      const isDecided = (item: { id: string }) => item.id === itemId
      if (LEDGER_WRITING_RESOLUTIONS.has(resolution)) {
        return applyLedgerReviewOutcome(queryClient, [accountId], isDecided)
      }

      // Nothing in the ledger changed, so its views keep their data rather than reloading
      return applyReviewDecision(queryClient, isDecided, transaction)
    },
    onError: () => applyRefusedReviewDecision(queryClient),
  })
}

export function useResolveReviewItem() {
  const queryClient = useQueryClient()
  return useMutation(resolveReviewItemMutationOptions(queryClient))
}

/** The items a bulk decision took, out of those it sent */
function decidedOf(items: BankReviewItem[], decidedIds: string[]): BankReviewItem[] {
  const decided = new Set(decidedIds)
  return items.filter((item) => decided.has(item.id))
}

/**
 * How a bulk add runs. It settles once the ledger and the review block both show the items added,
 * and a refusal reads the inbox again, as one of Add to ledger does
 *
 * The scope is the accounts the review block reads its items for, so its counts drop by every item
 * taken
 */
export function bulkAddReviewItemsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: Parameters<typeof bulkAddReviewItems>[0] & { scope: string[] | undefined }) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => bulkAddReviewItems(payload)),
    onSuccess: (result, { scope, items }) =>
      applyBulkReviewOutcome(queryClient, scope, decidedOf(items, result.decided_ids), { wroteLedger: true }),
    onError: () => applyRefusedReviewDecision(queryClient),
  })
}

export function useBulkAddReviewItems() {
  const queryClient = useQueryClient()
  return useMutation(bulkAddReviewItemsMutationOptions(queryClient))
}

/**
 * How a press of Approve all runs. It settles once the ledger and the review block both show the
 * items added, and a refusal reads the inbox again and adds nothing
 *
 * @param payload.scope - The accounts the block's list is read for, the same the press takes
 */
export function approveAllReviewItemsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: { scope: string[] | undefined }) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => approveAllReviewItems({ accountIds: payload.scope })),
    onSuccess: (result, { scope }) => applyApproveAllOutcome(queryClient, scope, result),
    onError: () => applyRefusedReviewDecision(queryClient),
  })
}

export function useApproveAllReviewItems() {
  const queryClient = useQueryClient()
  return useMutation(approveAllReviewItemsMutationOptions(queryClient))
}

/**
 * How a press of Approve selected runs. It settles as a bulk add does, and a refusal reads the inbox
 * again and adds nothing
 */
export function bulkApproveReviewItemsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: Parameters<typeof bulkApproveReviewItems>[0] & { scope: string[] | undefined }) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => bulkApproveReviewItems(payload)),
    onSuccess: (result, { scope, items }) =>
      applyBulkReviewOutcome(queryClient, scope, decidedOf(items, result.added_ids), {
        wroteLedger: result.added_ids.length > 0,
      }),
    onError: () => applyRefusedReviewDecision(queryClient),
  })
}

export function useBulkApproveReviewItems() {
  const queryClient = useQueryClient()
  return useMutation(bulkApproveReviewItemsMutationOptions(queryClient))
}

/**
 * How a press of Reapply updated rules runs. It settles once the review list has read the saved values again,
 * so the rows, the offer and Approve all follow together. A refusal changes nothing, so the list and
 * its offer stay as they are
 */
export function applyRulesToReviewItemsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: () => runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => applyRulesToReviewItems()),
    onSuccess: () => applyRulesOutcome(queryClient),
  })
}

export function useApplyRulesToReviewItems() {
  const queryClient = useQueryClient()
  return useMutation(applyRulesToReviewItemsMutationOptions(queryClient))
}

/**
 * How a bulk dismissal runs. The ledger keeps its data, and a refusal reads the inbox again
 */
export function bulkDismissReviewItemsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (payload: Parameters<typeof bulkDismissReviewItems>[0] & { scope: string[] | undefined }) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => bulkDismissReviewItems(payload)),
    onSuccess: (result, { scope, items }) =>
      applyBulkReviewOutcome(queryClient, scope, decidedOf(items, result.decided_ids), { wroteLedger: false }),
    onError: () => applyRefusedReviewDecision(queryClient),
  })
}

export function useBulkDismissReviewItems() {
  const queryClient = useQueryClient()
  return useMutation(bulkDismissReviewItemsMutationOptions(queryClient))
}

export function useRestoreBankValue() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: Parameters<typeof restoreBankValue>[0]) =>
      runWithMinimumPendingTime(ACTION_LOADING_MIN_MS, () => restoreBankValue(payload)),
    onSuccess: (transaction, { field }) => applyRestoredBankValue(queryClient, transaction, field),
  })
}
