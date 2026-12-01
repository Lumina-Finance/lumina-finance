import type { QueryClient } from '@tanstack/react-query'
import {
  accountKeys,
  bankSyncKeys,
  budgetKeys,
  heldBankTransactionKeys,
  importLayoutKeys,
  importRuleKeys,
  importSourceKeys,
  insightsKeys,
  lastImportKeys,
  taxAdvantagedCategoryKeys,
  transactionKeys,
  transactionOverviewKeys,
  userKeys,
} from '@/api/cache/queryKeys'
import { actionStatusTargets } from '@/api/cache/invalidation/actionStatus'
import { bankSyncTargets } from '@/api/cache/invalidation/bankSync'
import { dashboardTargets } from '@/api/cache/invalidation/dashboard'
import { insightsTargets } from '@/api/cache/invalidation/insights'
import { referenceDataTargets } from '@/api/cache/invalidation/referenceData'
import { runwayTargets } from '@/api/cache/invalidation/runway'
import { invalidateTargets, type InvalidationTarget } from '@/api/cache/invalidation/types'

const aggregateTargets: InvalidationTarget[] = [
  { queryKey: accountKeys.all },

  // Each account's bank link compares the bank's balance with the ledger's on a day in the profile timezone
  { queryKey: bankSyncKeys.accountAll },
  { queryKey: transactionKeys.all },
  { queryKey: transactionOverviewKeys.all },
  { queryKey: taxAdvantagedCategoryKeys.all },
  { queryKey: budgetKeys.all },
  ...dashboardTargets,
  ...insightsTargets,
  ...runwayTargets,

  // Whether adding a transaction is open can change with what the user adds and deletes
  ...actionStatusTargets,
]

const appDataTargets: InvalidationTarget[] = [
  ...aggregateTargets,
  ...referenceDataTargets,
  ...bankSyncTargets,
  { queryKey: lastImportKeys.all },
  { queryKey: importLayoutKeys.all },
  { queryKey: importRuleKeys.all },
  { queryKey: importSourceKeys.all },
  { queryKey: heldBankTransactionKeys.all },
  { queryKey: insightsKeys.savedRanges() },
  { queryKey: userKeys.profile(), exact: true },

  // The first and last day an export covers, read while its dialogue is open
  { queryKey: userKeys.exportDays(), exact: true },
]

const fxTargets: InvalidationTarget[] = [
  { queryKey: accountKeys.all },
  { queryKey: transactionKeys.all },
  { queryKey: transactionOverviewKeys.all },
  { queryKey: taxAdvantagedCategoryKeys.all },
  { queryKey: budgetKeys.all },
  ...dashboardTargets,
  ...insightsTargets,
  { queryKey: userKeys.runway(), exact: true },
]

/**
 * Invalidates account, transaction, budget, dashboard, insights, and runway data
 */
export function invalidateAggregateData(queryClient: QueryClient) {
  invalidateTargets(queryClient, aggregateTargets)
}

/**
 * Invalidates all app data after imports or broad session data changes
 */
export function invalidateAppData(queryClient: QueryClient) {
  invalidateTargets(queryClient, appDataTargets)
}

/**
 * Invalidates data whose displayed values depend on exchange rates
 */
export function invalidateFxData(queryClient: QueryClient) {
  invalidateTargets(queryClient, fxTargets)
}
