/**
 * Tests which missing budget periods the Budgets page goes on to create after the server refuses one
 */
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/auth'
import type { CreateBudgetPayload } from '@/api/budgets'
import { createMissingPeriods } from '@/pages/budgets/utils/budgetBackfill'

const PERIODS: CreateBudgetPayload[] = [
  { baseBudgetId: 'shared', period_start: '2026-06-01', overall_limit: 20000 },
  { baseBudgetId: 'shared', period_start: '2026-07-01', overall_limit: 20000 },
  { baseBudgetId: 'own', period_start: '2026-07-01', overall_limit: 10000 },
]

/**
 * Runs the missing periods with the first request failing, and returns the outcome with each period asked for
 */
async function runWithFirstFailing(error: Error | null) {
  const create = vi.fn<(payload: CreateBudgetPayload) => Promise<unknown>>().mockResolvedValue(undefined)
  if (error) create.mockRejectedValueOnce(error)
  const shouldRefetch = await createMissingPeriods(PERIODS, create)
  return { shouldRefetch, asked: create.mock.calls.map(([period]) => `${period.baseBudgetId} ${period.period_start}`) }
}

describe('createMissingPeriods', () => {
  const everyPeriod = ['shared 2026-06-01', 'shared 2026-07-01', 'own 2026-07-01']

  it.each([
    ['creates every period, a shared budget included', null, everyPeriod, true],
    [
      'passes over a budget shared to read and still creates the others',
      new ApiError('Insufficient permissions', 403),
      ['shared 2026-06-01', 'own 2026-07-01'],
      true,
    ],
    ['goes on when someone else already added the period', new ApiError('Already exists', 409), everyPeriod, true],
    ['stops at a server error', new ApiError('Server error', 500), ['shared 2026-06-01'], false],
    ['stops when the connection fails', new TypeError('Failed to fetch'), ['shared 2026-06-01'], false],
  ])('%s', async (_, error, asked, shouldRefetch) => {
    expect(await runWithFirstFailing(error)).toEqual({ asked, shouldRefetch })
  })

  it.each([
    ['asks for no second read when every budget refuses', 403, false, 2],
    ['reads again when someone else added every period', 409, true, 3],
  ])('%s', async (_, status, shouldRefetch, requests) => {
    const fail = vi.fn().mockRejectedValue(new ApiError('Refused', status))

    expect(await createMissingPeriods(PERIODS, fail)).toBe(shouldRefetch)
    expect(fail).toHaveBeenCalledTimes(requests)
  })
})
