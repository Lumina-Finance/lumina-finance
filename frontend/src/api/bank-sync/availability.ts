import type { BankProvidersResponse } from '@/api/bank-sync/types'

/**
 * Whether the deployment lets the user link through one of its providers. Until the providers are read
 * the answer is no, so a deployment without bank sync never shows a bank screen, even for a moment
 *
 * @param providers - The deployment's providers and whether the user may link, undefined until read
 */
export function offersBankSync(providers: BankProvidersResponse | undefined): boolean {
  return providers !== undefined && providers.may_link && providers.providers.length > 0
}

/**
 * Whether the user's review items are read: with a live link, while the deployment lets them link, or while
 * any item waits, since rows of an imported file wait with no bank behind them
 *
 * @param linkCount - How many bank links the user has, undefined until read
 * @param providers - The deployment's providers and whether an item waits, undefined until read
 */
export function readsBankItems(linkCount: number | undefined, providers: BankProvidersResponse | undefined): boolean {
  return (linkCount ?? 0) > 0 || offersBankSync(providers) || providers?.has_waiting_items === true
}

/**
 * Whether no bank sync worker has checked in lately, so nothing would start a sync. On a server with
 * none this stays so until bank sync is set up
 *
 * @param providers - Whether a bank sync worker has checked in, undefined until read
 */
export function isBankSyncNotSetUp(providers: BankProvidersResponse | undefined): boolean {
  return providers !== undefined && !providers.sync_running
}
