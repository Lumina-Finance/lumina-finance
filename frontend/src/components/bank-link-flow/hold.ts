import { isBankSyncNotSetUp, type BankProvidersResponse } from '@/api/bank-sync'
import { BANK_SYNC_NOT_SET_UP_REASON, TWO_FACTOR_REQUIRED_REASON } from '@/components/bank-link-flow/constants'

/**
 * Why every bank action is held back for the user, or null when none is: the account needs two-factor
 * sign-in first, or no bank sync worker has checked in. Two-factor sign-in comes first, since the user can
 * fix it themselves
 *
 * @param providers - Whether the account needs two-factor sign-in and whether the worker is running, undefined until read
 */
export function findBankSyncHoldReason(providers: BankProvidersResponse | undefined): string | null {
  if (providers?.two_factor_required) return TWO_FACTOR_REQUIRED_REASON
  if (isBankSyncNotSetUp(providers)) return BANK_SYNC_NOT_SET_UP_REASON
  return null
}

/**
 * Whether a reason holding a bank action back is one that holds every bank action, and so is printed on
 * the page with the way to fix it
 *
 * @param reason - The reason a bank action is held back, or null
 */
export function isBankSyncHoldReason(reason: string | null | undefined): reason is string {
  return reason === TWO_FACTOR_REQUIRED_REASON || reason === BANK_SYNC_NOT_SET_UP_REASON
}
