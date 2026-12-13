/**
 * Covers the cache writes after a profile change, so a new timezone or base currency doesn't leave a
 * view built on the old one on screen
 *
 * These tests catch an account's bank link keeping a ledger balance taken at the end of the bank's
 * balance date in the old timezone, and totals staying in the old base currency until the window
 * next gains focus
 */
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { accountKeys, bankSyncKeys, transactionOverviewKeys } from '@/api/cache/queryKeys'
import { invalidateProfileUpdateCaches } from '@/api/cache/updates/user'

describe('invalidateProfileUpdateCaches', () => {
  it('reads each bank link again when the timezone changes, since its ledger ends on a day in it', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(bankSyncKeys.accountStatus('everyday'), {})

    invalidateProfileUpdateCaches(queryClient, { tz: 'America/Phoenix' })

    expect(queryClient.getQueryState(bankSyncKeys.accountStatus('everyday'))?.isInvalidated).toBe(true)
  })

  it('reads the converted totals again when the base currency changes', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(accountKeys.all, [])
    queryClient.setQueryData(transactionOverviewKeys.all, {})

    invalidateProfileUpdateCaches(queryClient, { base_currency: 'USD' })

    expect(queryClient.getQueryState(accountKeys.all)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(transactionOverviewKeys.all)?.isInvalidated).toBe(true)
  })

  it('keeps the totals when only the name changes', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(accountKeys.all, [])

    invalidateProfileUpdateCaches(queryClient, { first_name: 'Ada' })

    expect(queryClient.getQueryState(accountKeys.all)?.isInvalidated).toBe(false)
  })
})
