/**
 * Verifies that invalidating app data also marks the export's first and last day stale, so an import in
 * another tab reaches an export dialogue that is open
 */
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { invalidateAppData } from '@/api/cache/invalidation'
import { userKeys } from '@/api/cache/queryKeys'

describe('app data invalidation', () => {
  it('marks the export days stale so another tab asks again', () => {
    const client = new QueryClient()
    client.setQueryData(userKeys.exportDays(), { first: '2023-05-02', last: '2024-11-20' })
    expect(client.getQueryState(userKeys.exportDays())?.isInvalidated).toBe(false)

    invalidateAppData(client)

    expect(client.getQueryState(userKeys.exportDays())?.isInvalidated).toBe(true)
    client.clear()
  })
})
