/**
 * Verifies that a change to how the user signs in marks stale what bank sync's hold for two-factor
 * sign-in shows: the providers' answer, each account's link and the link list. The connections and
 * the review inbox don't hang on it, so they stay fresh
 */
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { invalidateBankSyncSignInHold } from '@/api/cache/invalidation'
import { bankSyncKeys } from '@/api/cache/queryKeys'

describe('bank sync sign-in hold invalidation', () => {
  it('marks the providers, each account link and the link list stale, leaving the connections fresh', () => {
    const client = new QueryClient()
    const stale = [bankSyncKeys.providers(), bankSyncKeys.accountStatus('account-1'), bankSyncKeys.links()]
    const fresh = [bankSyncKeys.connections()]
    for (const key of [...stale, ...fresh]) client.setQueryData(key, {})

    invalidateBankSyncSignInHold(client)

    expect(stale.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, true, true])
    expect(fresh.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([false])
    client.clear()
  })
})
