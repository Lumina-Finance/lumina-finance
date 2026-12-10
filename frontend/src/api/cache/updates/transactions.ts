import type { InfiniteData, QueryClient } from '@tanstack/react-query'
import {
  invalidateAccountActivity,
  invalidateAccountBalances,
  invalidateAccountSpending,
  invalidateAccounts,
  invalidateAllAccountBalances,
  invalidateBankReviewItems,
  invalidateBudgets,
  invalidateDashboardBalance,
  invalidateDashboardBudgets,
  invalidateDashboardCredit,
  invalidateDashboardIncomeExpense,
  invalidateDashboardRecent,
  invalidateInsightsBalance,
  invalidateInsightsIncomeExpense,
  invalidateInsightsMerchants,
  invalidateMerchantLookupPages,
  invalidateRunway,
  invalidateTaxAdvantagedCategories,
  invalidateTransactionOverview as invalidateTransactionOverviewQueries,
  invalidateTransactions,
} from '@/api/cache/invalidation'
import { accountKeys, transactionKeys } from '@/api/cache/queryKeys'
import { uniqueIds } from '@/api/cache/invalidation/types'
import type { Account, AccountKind, AccountsOverview } from '@/api/accounts/types'
import type { BulkUpdateTransactionsPayload, Transaction, UpdateTransactionPayload } from '@/api/transactions/types'

// A split transaction's parts carry the categories, merchants and tags every total counts, so
// sending them reaches every set below that reads one of those
const TRANSACTION_LIST_FIELDS = new Set<keyof UpdateTransactionPayload>([
  'account_id',
  'dt',
  'category_id',
  'amount',
  'merchant_id',
  'notes',
  'tag_ids',
  'counterparty_account_id',
  'counterparty_account_scope',
  'parts',
])

const TRANSACTION_OVERVIEW_FIELDS = new Set<keyof UpdateTransactionPayload>([
  'account_id',
  'dt',
  'category_id',
  'amount',
  'merchant_id',
  'notes',
  'parts',
])

const ACCOUNT_BALANCE_FIELDS = new Set<keyof UpdateTransactionPayload>(['account_id', 'dt', 'amount'])

const ACCOUNT_ACTIVITY_FIELDS = new Set<keyof UpdateTransactionPayload>([
  'account_id',
  'dt',
  'category_id',
  'amount',
  'parts',
])

const DASHBOARD_RECENT_FIELDS = new Set<keyof UpdateTransactionPayload>([
  'account_id',
  'dt',
  'category_id',
  'amount',
  'merchant_id',
  'parts',
])

const INCOME_EXPENSE_FIELDS = new Set<keyof UpdateTransactionPayload>([
  'account_id',
  'dt',
  'category_id',
  'amount',
  'parts',
])

// Wider than the income and expense set, because a transfer between two accounts of one
// tax-advantaged category counts toward its limits or not depending on the account recorded on it,
// so editing only that account moves the contribution and withdrawal totals
const TAX_ADVANTAGED_FIELDS = new Set<keyof UpdateTransactionPayload>([
  'account_id',
  'dt',
  'category_id',
  'amount',
  'counterparty_account_id',
  'counterparty_account_scope',
])

const CREDIT_ACTIVITY_FIELDS = new Set<keyof UpdateTransactionPayload>(['account_id', 'amount'])

const MERCHANT_ACTIVITY_FIELDS = new Set<keyof UpdateTransactionPayload>([
  'account_id',
  'dt',
  'category_id',
  'amount',
  'merchant_id',
  'parts',
])

// Usage is ranked by decayed transaction count, excluding Balance Adjustment categories
const MERCHANT_USAGE_FIELDS = new Set<keyof UpdateTransactionPayload>(['dt', 'category_id', 'merchant_id', 'parts'])

// A waiting bank item shows its transaction's ledger date and amount, and goes once the transaction
// moves out of its account
const REVIEW_ITEM_FIELDS = new Set<keyof UpdateTransactionPayload>(['account_id', 'dt', 'amount'])

function patchTouches(patch: UpdateTransactionPayload, fields: Set<keyof UpdateTransactionPayload>): boolean {
  return Object.keys(patch).some((key) => fields.has(key as keyof UpdateTransactionPayload))
}

/**
 * Checks React Query results before reading infinite transaction pages
 */
function isInfiniteTransactionsData(data: unknown): data is InfiniteData<Transaction[]> {
  return (
    typeof data === 'object' &&
    data !== null &&
    'pages' in data &&
    Array.isArray((data as InfiniteData<Transaction[]>).pages)
  )
}

/**
 * Lists the transactions and every split transaction's parts. A list holds the parts inside their split transaction
 */
function withParts(transactions: readonly Transaction[]): Transaction[] {
  return transactions.flatMap((transaction) => [transaction, ...(transaction.parts ?? [])])
}

/**
 * Finds a cached transaction in detail or list responses to invalidate old and new account scopes. A
 * part is found inside its split transaction
 */
export function findCachedTransaction(queryClient: QueryClient, transactionId: string): Transaction | undefined {
  return findCachedTransactions(queryClient, [transactionId])[0]
}

/**
 * Finds several cached transactions in one pass over the cache, as `findCachedTransaction` finds
 * one, so a bulk action over many rows doesn't scan every cached list once for each
 *
 * @param queryClient - The client holding the cached transactions
 * @param transactionIds - The transactions to find
 * @returns Each transaction in the order asked, or undefined where none is cached
 */
export function findCachedTransactions(
  queryClient: QueryClient,
  transactionIds: readonly string[],
): (Transaction | undefined)[] {
  const wanted = new Set(transactionIds)
  const found = new Map<string, Transaction>()
  const transactionQueries = queryClient.getQueriesData<Transaction | Transaction[] | InfiniteData<Transaction[]>>({
    queryKey: transactionKeys.all,
    exact: false,
  })

  // The first copy found wins, the one findCachedTransaction would return
  const keep = (transaction: Transaction) => {
    if (wanted.has(transaction.id) && !found.has(transaction.id)) found.set(transaction.id, transaction)
  }
  for (const [, data] of transactionQueries) {
    if (!data) continue
    if (isInfiniteTransactionsData(data)) data.pages.forEach((page) => withParts(page).forEach(keep))
    else if (Array.isArray(data)) withParts(data).forEach(keep)
    else withParts([data]).forEach(keep)
  }
  return transactionIds.map((id) => found.get(id))
}

/**
 * Drops a transaction from every cached list right away so a deletion clears from the screen at once
 * instead of lingering until the refetch that invalidation schedules
 */
export function removeTransactionFromLists(queryClient: QueryClient, transactionId: string): void {
  removeTransactionsFromLists(queryClient, [transactionId])
}

/**
 * Drops several transactions from every cached list in one pass per list, for a bulk delete
 */
export function removeTransactionsFromLists(queryClient: QueryClient, transactionIds: string[]): void {
  const removed = new Set(transactionIds)
  const transactionQueries = queryClient.getQueriesData<Transaction | Transaction[] | InfiniteData<Transaction[]>>({
    queryKey: transactionKeys.all,
    exact: false,
  })

  // The ones left behind drop their link to a deleted one, so a refund shows no link at once
  const keep = (page: Transaction[]) =>
    page.filter((item) => !removed.has(item.id)).map((item) => withoutLinksTo(item, removed))

  for (const [queryKey, data] of transactionQueries) {
    if (!data) continue
    if (isInfiniteTransactionsData(data)) {
      queryClient.setQueryData<InfiniteData<Transaction[]>>(queryKey, {
        ...data,
        pages: data.pages.map(keep),
      })
    } else if (Array.isArray(data)) {
      queryClient.setQueryData<Transaction[]>(queryKey, keep(data))
    } else if (!removed.has(data.id)) {
      queryClient.setQueryData<Transaction>(queryKey, withoutLinksTo(data, removed))
    }
  }
}

/**
 * Returns the transaction without any link to the removed ones, its parts' links included, or the same
 * object when it has none
 */
function withoutLinksTo(transaction: Transaction, removed: Set<string>): Transaction {
  const refundOf = transaction.refund_of_transaction_id
  const refunds = transaction.refund_transaction_ids
  const dropsOriginal = refundOf != null && removed.has(refundOf)
  const dropsRefund = refunds?.some((id) => removed.has(id)) ?? false
  const parts = transaction.parts?.map((part) => withoutLinksTo(part, removed))
  const partsChanged = parts?.some((part, index) => part !== transaction.parts?.[index]) ?? false
  if (!dropsOriginal && !dropsRefund && !partsChanged) return transaction
  return {
    ...transaction,
    refund_of_transaction_id: dropsOriginal ? null : refundOf,
    refund_transaction_ids: refunds?.filter((id) => !removed.has(id)),
    ...(partsChanged && { parts }),
  }
}

/**
 * Puts the server's copy of a transaction in place of the cached one in every list and detail
 *
 * For a change that leaves every ledger value as it was, such as a review decision that only clears
 * the Needs review marker, so the rows update without the lists refetching
 *
 * Only a list works out a row's amount in its account's currency and in the base currency, and its
 * day's total adds them up, so the server's copy comes back without them and each row keeps its own,
 * with the sentence saying why one was left out. A caller whose change moves the amount or the date
 * reads the lists again for new ones
 */
export function replaceCachedTransaction(queryClient: QueryClient, transaction: Transaction): void {
  const replace = (item: Transaction): Transaction =>
    item.id === transaction.id
      ? {
          ...transaction,
          account_amount: item.account_amount,
          base_currency_amount: item.base_currency_amount,
          withheld_reason: item.withheld_reason,
        }
      : item
  const transactionQueries = queryClient.getQueriesData<Transaction | Transaction[] | InfiniteData<Transaction[]>>({
    queryKey: transactionKeys.all,
    exact: false,
  })

  for (const [queryKey, data] of transactionQueries) {
    if (!data) continue
    if (isInfiniteTransactionsData(data)) {
      if (!data.pages.some((page) => page.some((item) => item.id === transaction.id))) continue
      queryClient.setQueryData<InfiniteData<Transaction[]>>(queryKey, {
        ...data,
        pages: data.pages.map((page) => page.map(replace)),
      })
    } else if (Array.isArray(data)) {
      if (!data.some((item) => item.id === transaction.id)) continue
      queryClient.setQueryData<Transaction[]>(queryKey, data.map(replace))
    } else if (data.id === transaction.id) {
      queryClient.setQueryData<Transaction>(queryKey, transaction)
    }
  }
}

/**
 * Reads cached account plan links without triggering a network request during invalidation
 */
function getCachedAccountTaxAdvantagedCategoryId(
  queryClient: QueryClient,
  accountId: string,
): string | null | undefined {
  const detail = queryClient.getQueryData<Account>(accountKeys.detail(accountId))
  if (detail) return detail.tax_advantaged_category_id

  const accounts = queryClient.getQueryData<AccountsOverview[]>(accountKeys.list())
  return accounts?.find((account) => account.id === accountId)?.tax_advantaged_category_id
}

/**
 * Reads cached account kind so credit widgets only refresh when credit accounts may be affected
 */
function getCachedAccountKind(queryClient: QueryClient, accountId: string): AccountKind | undefined {
  const detail = queryClient.getQueryData<Account>(accountKeys.detail(accountId))
  if (detail) return detail.account_kind

  const accounts = queryClient.getQueryData<AccountsOverview[]>(accountKeys.list())
  return accounts?.find((account) => account.id === accountId)?.account_kind
}

export interface AccountActivityInvalidationOptions {
  refetchAccountList?: boolean
}

/**
 * Invalidates exact account balances when account IDs are known, or falls back to every account's
 */
function invalidateTransactionAccountBalances(queryClient: QueryClient, accountIds: string[]) {
  if (accountIds.length > 0) {
    invalidateAccountBalances(queryClient, accountIds)
    return
  }

  invalidateAllAccountBalances(queryClient)
}

/**
 * Invalidates exact account activity when account IDs are known, or falls back to the account list
 */
function invalidateTransactionAccountActivity(queryClient: QueryClient, accountIds: string[]) {
  if (accountIds.length > 0) {
    invalidateAccountActivity(queryClient, accountIds)
    return
  }

  invalidateAccounts(queryClient)
}

/**
 * Refreshes credit data only when changed transactions could affect revolving accounts
 */
function invalidateCreditActivity(queryClient: QueryClient, accountIds: string[]) {
  const mayAffectCredit =
    accountIds.length === 0 ||
    accountIds.some((accountId) => {
      const accountKind = getCachedAccountKind(queryClient, accountId)
      return accountKind === undefined || accountKind === 'revolving'
    })

  if (mayAffectCredit) invalidateDashboardCredit(queryClient)
}

/**
 * Invalidates contribution data for tax-advantaged plans linked to changed accounts
 */
function invalidateTaxAdvantagedActivity(queryClient: QueryClient, accountIds: string[]) {
  const categoryIds = uniqueIds(
    accountIds.map((accountId) => getCachedAccountTaxAdvantagedCategoryId(queryClient, accountId)),
  )
  invalidateTaxAdvantagedCategories(queryClient, categoryIds)
}

/**
 * Refreshes the review inbox when any of the transactions came from the bank, as when one is deleted,
 * alone or among others, since that deletes any item waiting about it too
 *
 * @param transactions - The transactions as cached before the change, any of them unknown to the
 * cache left undefined
 */
export function invalidateReviewIfFromBank(
  queryClient: QueryClient,
  transactions: ReadonlyArray<Pick<Transaction, 'bank_source'> | undefined>,
): void {
  if (transactions.some((transaction) => transaction?.bank_source)) invalidateBankReviewItems(queryClient)
}

/**
 * Refreshes the review inbox when an edit reaches what a waiting item shows of a bank-imported
 * transaction
 *
 * An item shows its transaction's ledger date and amount. The server reads them from the ledger each
 * time it lists the item, and a move out of its account drops the transaction's bank record and the
 * item with it. Any other field, such as the category, tags or notes, leaves every item as it was
 *
 * @param transactions - The transactions the edit reached, as cached before it and as the server
 * answered, any of them unknown to the cache left undefined
 */
export function invalidateReviewOfEditedBankTransactions(
  queryClient: QueryClient,
  transactions: ReadonlyArray<Pick<Transaction, 'bank_source'> | undefined>,
  patch: UpdateTransactionPayload,
): void {
  if (patchTouches(patch, REVIEW_ITEM_FIELDS)) invalidateReviewIfFromBank(queryClient, transactions)
}

/**
 * Invalidates account activity and affected credit data after external workflows create transactions
 */
export function invalidateTransactionAccountData(
  queryClient: QueryClient,
  accountIds: string[],
  options: AccountActivityInvalidationOptions = {},
) {
  if (options.refetchAccountList) invalidateTransactionAccountBalances(queryClient, accountIds)
  invalidateTransactionAccountActivity(queryClient, accountIds)
  invalidateCreditActivity(queryClient, accountIds)
  invalidateTaxAdvantagedActivity(queryClient, accountIds)
}

export interface FinancialTransactionInvalidationOptions {
  deferAccountInvalidation?: boolean
  // Holds the transaction overview refresh for the caller to flush, so an open create modal does not
  // refetch the transactions page behind it on every save
  deferTransactionOverview?: boolean
  // Holds ranked merchant lookup refresh until a deferred create session is flushed
  deferMerchantLookupInvalidation?: boolean
}

/**
 * Invalidates aggregate views affected by created or deleted financial transactions
 */
export function invalidateFinancialTransactionData(
  queryClient: QueryClient,
  accountIds: string[],
  options: FinancialTransactionInvalidationOptions = {},
) {
  if (!options.deferTransactionOverview) invalidateTransactionOverviewQueries(queryClient)
  if (!options.deferMerchantLookupInvalidation) invalidateMerchantLookupPages(queryClient)
  invalidateDashboardBalance(queryClient)
  invalidateDashboardIncomeExpense(queryClient)
  invalidateDashboardRecent(queryClient)
  invalidateInsightsBalance(queryClient)
  invalidateInsightsIncomeExpense(queryClient)
  invalidateBudgets(queryClient)
  invalidateDashboardBudgets(queryClient)
  invalidateRunway(queryClient)
  if (!options.deferAccountInvalidation) {
    invalidateTransactionAccountBalances(queryClient, accountIds)
    invalidateTransactionAccountActivity(queryClient, accountIds)
    invalidateTaxAdvantagedActivity(queryClient, accountIds)
    invalidateCreditActivity(queryClient, accountIds)
  }
}

/**
 * Invalidates only the cached views whose inputs changed in a transaction patch
 */
export function invalidatePatchedTransactionData(
  queryClient: QueryClient,
  patch: UpdateTransactionPayload,
  accountIds: string[],
) {
  if (patchTouches(patch, TRANSACTION_LIST_FIELDS)) invalidateTransactions(queryClient)
  if (patchTouches(patch, TRANSACTION_OVERVIEW_FIELDS)) invalidateTransactionOverviewQueries(queryClient)
  if (patchTouches(patch, ACCOUNT_BALANCE_FIELDS)) {
    invalidateTransactionAccountBalances(queryClient, accountIds)
    invalidateDashboardBalance(queryClient)
    invalidateInsightsBalance(queryClient)
  }
  if (patchTouches(patch, ACCOUNT_ACTIVITY_FIELDS)) {
    invalidateTransactionAccountActivity(queryClient, accountIds)
  } else if (Object.hasOwn(patch, 'merchant_id')) {
    invalidateAccountSpending(queryClient, accountIds)
  }
  if (patchTouches(patch, DASHBOARD_RECENT_FIELDS)) invalidateDashboardRecent(queryClient)
  if (patchTouches(patch, INCOME_EXPENSE_FIELDS)) {
    invalidateDashboardIncomeExpense(queryClient)
    invalidateInsightsIncomeExpense(queryClient)
    invalidateBudgets(queryClient)
    invalidateDashboardBudgets(queryClient)
    invalidateRunway(queryClient)
  }
  if (patchTouches(patch, TAX_ADVANTAGED_FIELDS)) invalidateTaxAdvantagedActivity(queryClient, accountIds)
  if (patchTouches(patch, CREDIT_ACTIVITY_FIELDS)) invalidateCreditActivity(queryClient, accountIds)
  if (patchTouches(patch, MERCHANT_ACTIVITY_FIELDS)) invalidateInsightsMerchants(queryClient)
  if (patchTouches(patch, MERCHANT_USAGE_FIELDS)) invalidateMerchantLookupPages(queryClient)
}

/**
 * Invalidates the cached views a bulk transaction edit changed
 */
export function invalidateBulkUpdatedTransactionData(
  queryClient: QueryClient,
  payload: BulkUpdateTransactionsPayload,
  accountIds: string[],
) {
  invalidatePatchedTransactionData(queryClient, readBulkEditAsPatch(payload), accountIds)
}

/**
 * Reads a bulk edit as the single-transaction patch whose fields it could change on any row
 *
 * The field sets above are written against a single-transaction patch, so the bulk request has to
 * be read in those terms first. Its tag field is named differently and would otherwise match
 * nothing, and a move, a direction change or a set end would match neither the balances nor the
 * account activity, leaving the figures on the Accounts page wrong until something else refetched
 * them
 */
export function readBulkEditAsPatch(payload: BulkUpdateTransactionsPayload): UpdateTransactionPayload {
  const patch: UpdateTransactionPayload = {}
  if (payload.category_id !== undefined) patch.category_id = payload.category_id
  if (payload.merchant_id !== undefined) patch.merchant_id = payload.merchant_id
  if (payload.account_id !== undefined) patch.account_id = payload.account_id
  if (payload.dt !== undefined) patch.dt = payload.dt
  if (payload.notes !== undefined) patch.notes = payload.notes
  if (payload.add_tag_ids?.length || payload.override_tags) patch.tag_ids = payload.add_tag_ids ?? []

  // A direction change, whether it reaches every row or only the transfer rows, writes the sign of
  // the amount column, and a set end writes account_id on whichever rows resolve to be their own.
  // The request cannot say which rows those are, so a sent direction or end marks the column it
  // could touch rather than the column it always does. The placeholder values below are read only
  // for their key, never for what they hold
  if (payload.direction !== undefined || payload.transfer_direction !== undefined) patch.amount ??= 0
  if (payload.transfer_from !== undefined || payload.transfer_to !== undefined) patch.account_id ??= ''

  // Every bulk edit drops a counterparty account left recorded under a category that does not
  // record one, so the totals reading that field are refreshed whatever the request set
  patch.counterparty_account_id = null
  return patch
}
