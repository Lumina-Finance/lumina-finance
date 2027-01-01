import type { QueryClient } from '@tanstack/react-query'
import {
  invalidateAccountBalances,
  invalidateAccountData,
  invalidateBudgets,
  invalidateDashboardBalance,
  invalidateDashboardBudgets,
  invalidateDashboardCredit,
  invalidateDashboardCreditUtilization,
  invalidateDashboardIncomeExpense,
  invalidateDashboardRecent,
  invalidateImportRules,
  invalidateInsightsBalance,
  invalidateInsightsIncomeExpense,
  invalidateInsightsMerchants,
  invalidateRunway,
  invalidateRunwaySettings,
  invalidateTaxAdvantagedCategoryOverview,
  invalidateTaxAdvantagedCategories,
  invalidateTransactionOverview,
  invalidateTransactions,
  markTransactionsStale,
} from '@/api/cache/invalidation'
import { accountKeys } from '@/api/cache/queryKeys'
import type { Account, AccountsOverview, CreateAccountPayload } from '@/api/accounts/types'

/**
 * Updates cached list rows after account create or update responses
 */
export function updateCachedAccountList(queryClient: QueryClient, account: AccountsOverview) {
  queryClient.setQueryData<AccountsOverview[]>(accountKeys.list(), (accounts) => {
    if (!accounts) return [account]
    const index = accounts.findIndex((item) => item.id === account.id)
    if (index === -1) return [...accounts, account]
    return accounts.map((item) => (item.id === account.id ? account : item))
  })
}

/**
 * Reads a cached account from detail first, then falls back to the list row
 */
export function getCachedAccount(queryClient: QueryClient, accountId: string) {
  const detail = queryClient.getQueryData<Account>(accountKeys.detail(accountId))
  if (detail) return detail

  const accounts = queryClient.getQueryData<AccountsOverview[]>(accountKeys.list())
  return accounts?.find((account) => account.id === accountId)
}

function isRevolvingAccount(account: Pick<AccountsOverview, 'account_kind'> | undefined) {
  return account === undefined || account.account_kind === 'revolving'
}

/**
 * Invalidates credit widgets only when a changed account may affect revolving credit
 */
export function invalidateAccountCreditData(
  queryClient: QueryClient,
  account: Pick<AccountsOverview, 'account_kind'> | undefined,
) {
  if (isRevolvingAccount(account)) invalidateDashboardCredit(queryClient)
}

/**
 * Refreshes the import rules when an account is renamed, since a rule's row names the account its
 * condition is about
 *
 * @param previous - The account as cached before the update, or undefined when it was not cached,
 *   which refreshes the rules since what changed is unknown
 */
export function invalidateRenamedAccountData(
  queryClient: QueryClient,
  previous: Pick<AccountsOverview, 'name'> | undefined,
  account: Pick<AccountsOverview, 'name'>,
) {
  if (previous?.name === account.name) return
  invalidateImportRules(queryClient)
}

/**
 * Refreshes the credit widget's account list when a revolving account's name or institution changes,
 * since the chooser shows both but no total changes
 *
 * @param previous - The account as cached before the update, or undefined when it was not cached,
 *   which refreshes the list since what changed is unknown
 */
export function invalidateAccountCreditPicker(
  queryClient: QueryClient,
  previous: Pick<AccountsOverview, 'name' | 'institution'> | undefined,
  account: Pick<AccountsOverview, 'account_kind' | 'name' | 'institution'>,
) {
  if (!isRevolvingAccount(account)) return
  const isUnchanged =
    previous !== undefined &&
    previous.name === account.name &&
    (previous.institution?.id ?? null) === (account.institution?.id ?? null)
  if (!isUnchanged) invalidateDashboardCreditUtilization(queryClient)
}

/**
 * Invalidates tax-plan rollups for known plan IDs or all plans when the previous link is unknown
 */
export function invalidateAccountTaxAdvantagedCategoryData(
  queryClient: QueryClient,
  categoryIds: Array<string | null | undefined>,
) {
  const knownCategoryIds = categoryIds.filter((categoryId): categoryId is string => !!categoryId)
  const hasUnknownCategory = categoryIds.some((categoryId) => categoryId === undefined)
  if (knownCategoryIds.length === 0 && !hasUnknownCategory) return

  invalidateTaxAdvantagedCategories(queryClient, knownCategoryIds)
  invalidateTaxAdvantagedCategoryOverview(queryClient)
}

/**
 * Invalidates all aggregate views that depend on account activity or account visibility
 *
 * A deleted account keeps its own queries and its page's transaction list, since the page still
 * shows them while it animates out and refreshing them would only ask the server about an account
 * that is gone
 */
export function invalidateAccountAggregateData(
  queryClient: QueryClient,
  accountId: string,
  account: Pick<AccountsOverview, 'account_kind' | 'tax_advantaged_category_id'> | undefined,
  { isDeleted = false }: { isDeleted?: boolean } = {},
) {
  invalidateAccountData(queryClient, isDeleted ? [] : [accountId])

  // A rule's account condition says whether its account is gone, and archiving or deleting one
  // changes what the rule's row says
  invalidateImportRules(queryClient)
  if (isDeleted) {
    markTransactionsStale(queryClient)
  } else {
    invalidateTransactions(queryClient)
    invalidateTransactionOverview(queryClient)
  }
  invalidateDashboardBalance(queryClient)
  invalidateDashboardIncomeExpense(queryClient)
  invalidateDashboardRecent(queryClient)
  invalidateAccountCreditData(queryClient, account)
  invalidateInsightsBalance(queryClient)
  invalidateInsightsIncomeExpense(queryClient)
  invalidateInsightsMerchants(queryClient)
  invalidateBudgets(queryClient)
  invalidateDashboardBudgets(queryClient)
  invalidateRunwaySettings(queryClient)
  invalidateAccountTaxAdvantagedCategoryData(queryClient, [account?.tax_advantaged_category_id])
}

/**
 * Invalidates the rollups a newly created account joins. The account starts at a zero balance
 */
export function invalidateCreatedAccountData(
  queryClient: QueryClient,
  account: AccountsOverview,
  payload: CreateAccountPayload,
) {
  if (!account.is_archived && payload.credit_limit !== null) {
    invalidateAccountCreditData(queryClient, account)
  }
  if (account.tax_advantaged_category_id) {
    invalidateAccountTaxAdvantagedCategoryData(queryClient, [account.tax_advantaged_category_id])
  }
}

/**
 * Shows the balance a starting balance or a new value gave an account, and refreshes the transaction
 * lists that now hold its balance adjustment and every view built on balances. A balance adjustment is
 * never cash flow, so income, expense and budget views are left alone
 */
export function applyBalanceAdjustment(queryClient: QueryClient, account: Account) {
  queryClient.setQueryData(accountKeys.detail(account.id), account)
  updateCachedAccountList(queryClient, account)
  invalidateAccountBalances(queryClient, [account.id])
  invalidateViewsBuiltOnBalances(queryClient, account)
}

/**
 * Reads an account and every view a balance adjustment changes again after a save that failed, since one
 * that ended with no answer may still land, so they don't keep showing the balance from before it
 */
export function refreshAfterFailedBalanceAdjustment(queryClient: QueryClient, accountId: string) {
  invalidateAccountData(queryClient, [accountId])
  invalidateViewsBuiltOnBalances(queryClient, getCachedAccount(queryClient, accountId))
}

/**
 * Reads the account list and every view a starting balance changes again, after a save that created
 * several accounts at once and named none of them in its answer
 */
export function refreshAfterCreatingAccounts(queryClient: QueryClient) {
  invalidateAccountData(queryClient, [])
  invalidateViewsBuiltOnBalances(queryClient, undefined)
}

function invalidateViewsBuiltOnBalances(
  queryClient: QueryClient,
  account: Pick<AccountsOverview, 'account_kind'> | undefined,
) {
  invalidateTransactions(queryClient)
  invalidateTransactionOverview(queryClient)
  invalidateDashboardBalance(queryClient)
  invalidateDashboardRecent(queryClient)
  invalidateInsightsBalance(queryClient)
  invalidateRunway(queryClient)
  invalidateAccountCreditData(queryClient, account)
}
