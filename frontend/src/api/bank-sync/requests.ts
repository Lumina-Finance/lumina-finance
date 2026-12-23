import { authenticatedFetch } from '@/api/client'
import { REVIEW_PAGE_SIZE } from '@/api/bank-sync/constants'
import type {
  AccountBankStatus,
  AccountSetup,
  AddReviewItemPayload,
  ApplyRulesResult,
  ApproveAllResult,
  ApproveSelectedResult,
  BankAccountLink,
  BankConnection,
  BankHistoryReminder,
  BankImportRange,
  BankLink,
  BankProviderId,
  BankProvidersResponse,
  BankReviewBacklog,
  BankReviewPage,
  BankReviewItem,
  BulkAddReviewValues,
  BulkReviewResult,
  ClaimCredentialPayload,
  ConnectionBalanceMatch,
  DiscoveredBankAccounts,
  EditableBankField,
  FinishBankAuthorizationPayload,
  FinishBankAuthorizationResult,
  ImportBankRangePayload,
  LinkBankAccountPayload,
  BankHold,
  PendingBankTransaction,
  ReconnectConnectionResult,
  RecordConnectionBalanceMatchesPayload,
  SetUpAccountsPayload,
  StartBankAuthorizationPayload,
  StartBankAuthorizationResult,
  UnlinkResult,
} from '@/api/bank-sync/types'
import type { Transaction } from '@/api/transactions/types'
import { buildQueryString } from '@/api/utils/queryString'

// How long a claim or a reconnect may go unanswered. The server answers each only after two requests
// to the provider, claiming the credential and then listing the bank accounts, and lets each take 5
// seconds to resolve the provider's host, 5 to connect and 30 for each wait on the answer, about 80 in
// all for answers that arrive in one piece. The rest covers a host whose first addresses can't be
// reached, since each further one gets its own 5 to connect
const PROVIDER_REQUEST_TIMEOUT_MS = 2 * 60_000

/**
 * Sends a POST with an optional JSON body
 *
 * @param options.timeoutMs - How long to wait for an answer, when it differs from the shared request limit
 * @param options.signal - Aborts the request when the load that asked for it is abandoned
 */
function post<T>(
  path: string,
  body?: unknown,
  { timeoutMs, signal }: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  return authenticatedFetch<T>(path, {
    method: 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
    timeoutMs,
    signal,
  })
}

/**
 * Fetches the enabled providers, whether this user may link bank accounts and whether sync is running
 *
 * @param signal - Aborts the request when the load that asked for it is abandoned
 */
export function fetchBankProviders(signal?: AbortSignal) {
  return authenticatedFetch<BankProvidersResponse>('/bank-sync/providers', { signal })
}

/**
 * Fetches the user's connections
 *
 * @param signal - Aborts the request when the load that asked for it is abandoned
 */
export function fetchBankConnections(signal?: AbortSignal) {
  return authenticatedFetch<BankConnection[]>('/bank-sync/connections', { signal })
}

/**
 * Claims the credential the user pasted, storing the access the provider exchanges it for as a new connection
 */
export function claimCredential(payload: ClaimCredentialPayload) {
  return post<BankConnection>('/bank-sync/connections', payload, { timeoutMs: PROVIDER_REQUEST_TIMEOUT_MS })
}

/**
 * Starts the user's sign-in at their bank, answering with the bank's address to send the browser to
 */
export function startBankAuthorization(payload: StartBankAuthorizationPayload) {
  return post<StartBankAuthorizationResult>('/bank-sync/authorizations', payload, {
    timeoutMs: PROVIDER_REQUEST_TIMEOUT_MS,
  })
}

/**
 * Finishes a sign-in at the bank with what the bank returned, saving or reconnecting the connection.
 * The server spends the sign-in on its first answer, so a second try is refused
 */
export function finishBankAuthorization(payload: FinishBankAuthorizationPayload) {
  return post<FinishBankAuthorizationResult>('/bank-sync/authorizations/finish', payload, {
    timeoutMs: PROVIDER_REQUEST_TIMEOUT_MS,
  })
}

/**
 * Replaces a rejected credential with the access a newly pasted one yields, keeping the connection and
 * the accounts linked through it
 */
export function reconnectBankConnection({
  connectionId,
  credentials,
}: {
  connectionId: string
  credentials: Record<string, string>
}) {
  return post<ReconnectConnectionResult>(
    `/bank-sync/connections/${connectionId}/reconnect`,
    { credentials },
    { timeoutMs: PROVIDER_REQUEST_TIMEOUT_MS },
  )
}

/**
 * Sets a connection's nickname, or clears it with a blank one
 */
export function updateBankConnection({ connectionId, nickname }: { connectionId: string; nickname: string }) {
  return authenticatedFetch<BankConnection>(`/bank-sync/connections/${connectionId}`, {
    method: 'PATCH',
    body: JSON.stringify({ nickname }),
  })
}

/**
 * Stops sync for every account using the connection and deletes its stored credential
 */
export function deleteBankConnection(connectionId: string) {
  return authenticatedFetch<UnlinkResult>(`/bank-sync/connections/${connectionId}`, { method: 'DELETE' })
}

/**
 * Lists the bank accounts a connection returns, described relative to the account being linked
 *
 * @param signal - Aborts the request when the load that asked for it is abandoned
 */
export function fetchDiscoveredBankAccounts(connectionId: string, accountId: string, signal?: AbortSignal) {
  return authenticatedFetch<DiscoveredBankAccounts>(
    `/bank-sync/connections/${connectionId}/accounts` + buildQueryString({ for_account_id: accountId }),
    { signal },
  )
}

/**
 * Fetches every one of the user's links with its status
 *
 * @param signal - Aborts the request when the load that asked for it is abandoned
 */
export function fetchBankLinks(signal?: AbortSignal) {
  return authenticatedFetch<BankLink[]>('/bank-sync/links', { signal })
}

/**
 * Fetches an account's bank link with its status
 *
 * @param signal - Aborts the request when the load that asked for it is abandoned
 */
export function fetchAccountBankStatus(accountId: string, signal?: AbortSignal) {
  return authenticatedFetch<AccountBankStatus>(`/accounts/${accountId}/bank-link`, { signal })
}

/**
 * Fetches where an import into the account may start. That depends on how much history the provider
 * the import would come from allows
 *
 * @param signal - Aborts the request when the load that asked for it is abandoned
 */
export function fetchImportRange(accountId: string, provider: BankProviderId, signal?: AbortSignal) {
  return authenticatedFetch<BankImportRange>(
    `/accounts/${accountId}/bank-link/import-range` + buildQueryString({ provider }),
    { signal },
  )
}

/**
 * Links, or relinks, an account to one bank account and starts its import
 */
export function createBankLink({ account_id: accountId, ...payload }: LinkBankAccountPayload) {
  return post<BankAccountLink>(`/accounts/${accountId}/bank-link`, payload)
}

export function deleteBankLink(accountId: string) {
  return authenticatedFetch<UnlinkResult>(`/accounts/${accountId}/bank-link`, { method: 'DELETE' })
}

/**
 * Asks for a sync of the account's link now, or while its import waits for the user's other accounts
 * to join it, starts that import at once. The server refuses it while the request budget is spent or
 * a job covering the link is already running
 */
export function syncBankLink(accountId: string) {
  return post<BankLink>(`/accounts/${accountId}/bank-link/sync`)
}

/**
 * Starts importing a date range into the linked account, fetched after its connection's routine
 * sync. The server refuses it while a range already runs, and for every reason it refuses Sync now
 */
export function importBankRange({ accountId, ...payload }: ImportBankRangePayload) {
  return post<BankLink>(`/accounts/${accountId}/bank-link/range-import`, payload)
}

/**
 * Dismisses the history reminder as it showed, and returns the account's bank link without it. A
 * newer reminder raised meanwhile stays, and the answer carries it
 */
export function dismissHistoryReminder({ accountId, reminder }: { accountId: string; reminder: BankHistoryReminder }) {
  // Named one by one, since the server refuses a field its form does not have and a reminder may gain some
  return post<AccountBankStatus>(`/accounts/${accountId}/bank-link/history-reminder/dismiss`, {
    requested_start: reminder.requested_start,
    earliest_returned: reminder.earliest_returned,
  })
}

/**
 * Dismisses the reminder that some of a day's transactions may be missing, and returns the account's
 * bank link without it. A later day raised meanwhile stays, and the answer carries it
 */
export function dismissCutOffDay({ accountId, day }: { accountId: string; day: string }) {
  return post<AccountBankStatus>(`/accounts/${accountId}/bank-link/cut-off-day/dismiss`, { day })
}

/**
 * Sets whether the bank gives what a linked credit card owes as a positive balance, and returns the
 * account's bank link with its balance read that way
 */
export function setBankReportsOwedAsPositive({ accountId, value }: { accountId: string; value: boolean }) {
  return authenticatedFetch<AccountBankStatus>(`/accounts/${accountId}/bank-link`, {
    method: 'PATCH',
    body: JSON.stringify({ bank_reports_owed_as_positive: value }),
  })
}

/**
 * Records the offered balance match and returns the account's bank link with any difference left
 * offered. The offered amount, in minor units signed as the ledger keeps them, names the offer the
 * person was shown and is the amount recorded, so the server refuses once that offer has moved
 */
export function recordBalanceMatch({ accountId, offeredAmount }: { accountId: string; offeredAmount: number }) {
  return post<AccountBankStatus>(`/accounts/${accountId}/bank-link/balance-match`, {
    offered_amount: offeredAmount,
  })
}

/**
 * Fetches the bank accounts on a connection that no account follows yet
 *
 * @param signal - Aborts the request when the load that asked for it is abandoned
 */
export function fetchAccountSetup(connectionId: string, signal?: AbortSignal) {
  return authenticatedFetch<AccountSetup>(`/bank-sync/connections/${connectionId}/setup`, { signal })
}

/**
 * Links and creates accounts for a connection's bank accounts in one save, all or none of them
 */
export function setUpAccounts({ connectionId, ...payload }: SetUpAccountsPayload) {
  return post<BankConnection>(`/bank-sync/connections/${connectionId}/setup`, payload)
}

/**
 * Fetches the accounts linked through a connection whose balance differs from their bank's
 *
 * @param signal - Aborts the request when the load that asked for it is abandoned
 */
export function fetchConnectionBalanceMatches(connectionId: string, signal?: AbortSignal) {
  return authenticatedFetch<ConnectionBalanceMatch[]>(`/bank-sync/connections/${connectionId}/balance-matches`, {
    signal,
  })
}

/**
 * Records several accounts' balance matches in one save, all or none of them, and returns what is left
 * to match. The server refuses once any amount has moved from the one shown
 */
export function recordConnectionBalanceMatches({ connectionId, matches }: RecordConnectionBalanceMatchesPayload) {
  return post<ConnectionBalanceMatch[]>(`/bank-sync/connections/${connectionId}/balance-matches`, { matches })
}

/**
 * Fetches one page of the review inbox, newest first, for some accounts or for all of them
 *
 * @param signal - Aborts the request when the load that asked for it is abandoned
 */
export function fetchReviewPage(
  { accountIds, cursor }: { accountIds?: string[]; cursor?: string | null },
  signal?: AbortSignal,
) {
  return authenticatedFetch<BankReviewPage>(
    '/bank-review/items' +
      buildQueryString({
        account_id: accountIds,
        cursor,
        limit: REVIEW_PAGE_SIZE,
      }),
    { signal },
  )
}

/**
 * Fetches each account's review backlog, for some accounts or for all of them
 *
 * @param signal - Aborts the request when the load that asked for it is abandoned
 */
export function fetchReviewBacklogs(accountIds?: string[], signal?: AbortSignal) {
  return authenticatedFetch<BankReviewBacklog[]>(
    '/bank-review/backlogs' + buildQueryString({ account_id: accountIds }),
    { signal },
  )
}

/**
 * Adds a new item to the ledger with the values the user chose, answering with the transaction made
 */
export function addReviewItem({ itemId, payload }: { itemId: string; payload: AddReviewItemPayload }) {
  return post<Transaction>(`/bank-review/items/${itemId}/add`, payload)
}

/**
 * How a review item is settled without being added: dismissing a new item, or deciding a correction
 * or removal
 */
export type ReviewResolution = 'dismiss' | 'accept-change' | 'keep-current' | 'remove-from-ledger' | 'keep-transaction'

/**
 * Settles a review item without adding it
 *
 * Accepting a change and both ways of keeping answer with the ledger transaction as it now stands, so
 * its bank source can be patched in place. Dismissing and removing from the ledger answer with nothing
 */
export function resolveReviewItem({ itemId, resolution }: { itemId: string; resolution: ReviewResolution }) {
  return post<Transaction | undefined>(`/bank-review/items/${itemId}/${resolution}`)
}

/** The items a bulk decision sends, each at the version the list showed */
function toSentItems(items: BankReviewItem[]) {
  return items.map(({ id, version }) => ({ id, version }))
}

/**
 * Adds new items to the ledger with one set of values, each at its own bank amount, skipping any
 * that changed since the list showed them
 */
export function bulkAddReviewItems({ items, values }: { items: BankReviewItem[]; values: BulkAddReviewValues }) {
  return post<BulkReviewResult>('/bank-review/items/bulk-add', { items: toSentItems(items), ...values })
}

/**
 * Adds every waiting new item whose saved values hold a merchant and a category, over the accounts
 * the list shows, pages not loaded included
 *
 * @param accountIds - The accounts the list is filtered to, or undefined for every account of the user's own
 */
export function approveAllReviewItems({ accountIds }: { accountIds: string[] | undefined }) {
  return post<ApproveAllResult>('/bank-review/items/approve-all', { account_ids: accountIds ?? null })
}

/**
 * Adds the ticked new items whose saved values hold a merchant and a category, each with its own
 * values, leaving any that isn't ready or changed since it was ticked
 *
 * @param items - The items, each at the version it had when the user ticked it
 */
export function bulkApproveReviewItems({ items }: { items: BankReviewItem[] }) {
  return post<ApproveSelectedResult>('/bank-review/items/bulk-approve', { items: toSentItems(items) })
}

/**
 * Puts every waiting new item of the user's own accounts through the import rules as they stand now
 * and saves the values the rules give, whatever accounts the list is filtered to
 */
export function applyRulesToReviewItems() {
  return post<ApplyRulesResult>('/bank-review/items/apply-rules')
}

/**
 * Dismisses new items, skipping any that changed since the list showed them
 */
export function bulkDismissReviewItems({ items }: { items: BankReviewItem[] }) {
  return post<BulkReviewResult>('/bank-review/items/bulk-dismiss', { items: toSentItems(items) })
}

/**
 * Lists the transactions the bank hasn't posted yet, newest first, for some accounts or for all of them
 *
 * @param signal - Aborts the request when the load that asked for it is abandoned
 */
export function fetchPendingBankTransactions(accountIds?: string[], signal?: AbortSignal) {
  return authenticatedFetch<PendingBankTransaction[]>(
    '/bank-sync/pending' + buildQueryString({ account_id: accountIds }),
    { signal },
  )
}

/**
 * Lists the bank records of no amount, newest first, for some accounts or for all of them
 *
 * @param signal - Aborts the request when the load that asked for it is abandoned
 */
export function fetchBankHolds(accountIds?: string[], signal?: AbortSignal) {
  return authenticatedFetch<BankHold[]>('/bank-sync/holds' + buildQueryString({ account_id: accountIds }), { signal })
}

/**
 * Puts the bank's date or amount back on a bank-imported transaction, answering with the transaction
 */
export function restoreBankValue({ transactionId, field }: { transactionId: string; field: EditableBankField }) {
  return post<Transaction>(`/bank-sync/transaction-sources/${transactionId}/restore`, { field })
}
