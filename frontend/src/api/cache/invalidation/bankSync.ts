import type { QueryClient } from '@tanstack/react-query'
import { actionStatusTargets } from '@/api/cache/invalidation/actionStatus'
import { bankSyncKeys } from '@/api/cache/queryKeys'
import { invalidateTargets, type InvalidationTarget } from '@/api/cache/invalidation/types'

// The review inbox with its backlogs
const reviewItemTargets: InvalidationTarget[] = [{ queryKey: bankSyncKeys.reviewAll }]

// What waits outside the ledger: the review items, the pending strip and the holds, and the providers,
// whose answer says whether any item waits
const reviewTargets: InvalidationTarget[] = [
  ...reviewItemTargets,
  { queryKey: bankSyncKeys.providers(), exact: true },
  { queryKey: bankSyncKeys.pendingAll },
  { queryKey: bankSyncKeys.holdsAll },
]

const linkListTarget: InvalidationTarget = { queryKey: bankSyncKeys.links(), exact: true }

const connectionsTarget: InvalidationTarget = { queryKey: bankSyncKeys.connections(), exact: true }

// What is left to set up or to match on a connection, both worked out from its links and the accounts
const connectionWorkTargets: InvalidationTarget[] = [
  { queryKey: bankSyncKeys.accountSetupAll },
  { queryKey: bankSyncKeys.balanceMatchesAll },
]

/**
 * What bank sync shows of the user's data besides each account's bank link: the review inbox with its
 * backlogs, the pending rows, the link list, and the connections with what is left to set up or match on
 * each. A review decision, sync, link or connection made in another tab or on another device changes them
 */
export const bankSyncTargets: InvalidationTarget[] = [
  ...reviewTargets,
  linkListTarget,
  connectionsTarget,
  ...connectionWorkTargets,
]

/**
 * Invalidates what shows how links and connections stand: each account's bank link status, the
 * connections with their request budgets and what is left to set up or match on each, and the providers with the institutions in use
 */
export function invalidateBankSyncStatus(queryClient: QueryClient) {
  invalidateTargets(queryClient, [
    { queryKey: bankSyncKeys.accountAll },
    connectionsTarget,
    ...connectionWorkTargets,
    { queryKey: bankSyncKeys.providers(), exact: true },

    // A sync pressed or refused may have changed whether the next one is open
    ...actionStatusTargets,
  ])
}

/**
 * Invalidates what waits outside the ledger: the review inbox and the pending strip
 */
export function invalidateBankReview(queryClient: QueryClient) {
  invalidateTargets(queryClient, reviewTargets)
}

/**
 * Invalidates the review inbox, leaving the pending strip, since only a sync changes it
 */
export function invalidateBankReviewItems(queryClient: QueryClient) {
  invalidateTargets(queryClient, reviewItemTargets)
}

/**
 * Invalidates the link list. Its waiting counts and pause move with every review decision
 */
export function invalidateBankLinks(queryClient: QueryClient) {
  invalidateTargets(queryClient, [linkListTarget])
}

/**
 * Invalidates one account's bank link, with its balances and any offer it makes, the link list showing
 * its status and the balances left to match
 */
export function invalidateAccountBankLink(queryClient: QueryClient, accountId: string) {
  invalidateTargets(queryClient, [
    { queryKey: bankSyncKeys.accountStatus(accountId), exact: true },
    linkListTarget,
    { queryKey: bankSyncKeys.balanceMatchesAll },
  ])
}

/**
 * Invalidates what hangs on the user's way of signing in: whether bank sync is held for two-factor
 * sign-in, and each link's state, paused or not. Adding or removing an authenticator app or a passkey,
 * linking or unlinking a sign-in provider and setting a password each change it
 */
export function invalidateBankSyncSignInHold(queryClient: QueryClient) {
  invalidateTargets(queryClient, [
    { queryKey: bankSyncKeys.providers(), exact: true },
    { queryKey: bankSyncKeys.accountAll },
    linkListTarget,
  ])
}
