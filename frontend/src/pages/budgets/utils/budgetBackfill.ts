import { ApiError } from '@/api/auth'
import type { CreateBudgetPayload } from '@/api/budgets'

/**
 * Creates missing budget periods one at a time, so a failed earlier period does not hide later backend state
 *
 * Returns whether the budgets need fetching again. A budget whose period is refused, such as one shared
 * with the user to read, is passed over so the other budgets still get theirs, and any other failure stops the run
 */
export async function createMissingPeriods(
  periods: CreateBudgetPayload[],
  createBudgetInstance: (payload: CreateBudgetPayload) => Promise<unknown>,
): Promise<boolean> {
  const refusedBudgetIds = new Set<string>()
  let shouldRefetch = false
  for (const { baseBudgetId, period_start, overall_limit } of periods) {
    if (refusedBudgetIds.has(baseBudgetId)) continue
    try {
      await createBudgetInstance({ baseBudgetId, period_start, overall_limit })
      shouldRefetch = true
    } catch (error) {
      if (!(error instanceof ApiError)) return false
      if (error.status === 403) {
        refusedBudgetIds.add(baseBudgetId)
        continue
      }

      // A 409 means another request already created the period, so refetch to converge local query data with the backend
      if (error.status !== 409) return false
      shouldRefetch = true
    }
  }
  return shouldRefetch
}
