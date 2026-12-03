/**
 * Covers how an action's status is read, through the query cache the app runs on
 *
 * These tests catch a build asking the server while no control needs the answer, the question sent to
 * the wrong address, and a page opened again showing an earlier answer without asking
 */
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { authenticatedFetchMock } = vi.hoisted(() => ({
  authenticatedFetchMock: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  authenticatedFetch: authenticatedFetchMock,
}))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ accessToken: 'token' }),
}))

import { actionStatusQueryOptions } from '@/api/action-status/hooks'

const OPEN = { open: true, reason: null, reopens_at: null }
const CLOSED = { open: false, reason: 'You can sync again on 29 November 2026', reopens_at: '2026-11-29T00:00:00Z' }

let queryClient: QueryClient
let unsubscribes: Array<() => void> = []

beforeEach(() => {
  authenticatedFetchMock.mockReset()
  authenticatedFetchMock.mockResolvedValue({ actions: { sync_now: CLOSED } })
  queryClient = new QueryClient()
})

afterEach(() => {
  for (const unsubscribe of unsubscribes) unsubscribe()
  unsubscribes = []
  queryClient.clear()
})

/** Mounts a reader, the way a page holding the control opening does, once any read it starts has settled */
async function mountReader(enabled: boolean) {
  const observer = new QueryObserver(queryClient, actionStatusQueryOptions('sync_now', enabled))
  unsubscribes.push(observer.subscribe(() => {}))
  await vi.waitFor(() => expect(observer.getCurrentResult().fetchStatus).toBe('idle'))
  return observer.getCurrentResult()
}

describe('the action status read', () => {
  it('never asks the server while no control needs the answer', async () => {
    const result = await mountReader(false)

    expect(authenticatedFetchMock).not.toHaveBeenCalled()
    expect(result.data).toBeUndefined()
  })

  it('asks about the one action and gives that action’s answer, sentence and time whole', async () => {
    const result = await mountReader(true)

    expect(authenticatedFetchMock.mock.calls).toEqual([
      ['/me/action-status?action=sync_now', expect.objectContaining({ signal: expect.any(AbortSignal) })],
    ])
    expect(result.data).toEqual(CLOSED)
  })

  it('asks again each time a page that reads it opens, so a lifted limit opens the control', async () => {
    await mountReader(true)
    authenticatedFetchMock.mockResolvedValue({ actions: { sync_now: OPEN } })

    const result = await mountReader(true)

    expect(authenticatedFetchMock).toHaveBeenCalledTimes(2)
    expect(result.data).toEqual(OPEN)
  })

  it('reads again after a sync is pressed, since the press may have used the last of a limit', async () => {
    await mountReader(true)
    authenticatedFetchMock.mockResolvedValue({ actions: { sync_now: OPEN } })

    const { invalidateBankSyncStatus } = await import('@/api/cache/invalidation')
    invalidateBankSyncStatus(queryClient)

    await vi.waitFor(() => expect(authenticatedFetchMock).toHaveBeenCalledTimes(2))
  })
})
