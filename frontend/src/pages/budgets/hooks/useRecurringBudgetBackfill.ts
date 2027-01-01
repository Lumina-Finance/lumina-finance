import { useEffect, useRef } from 'react'
import type { CreateBudgetPayload } from '@/api/budgets'
import type { BudgetCardViewModel } from '@/pages/budgets/types'
import { createMissingPeriods } from '@/pages/budgets/utils/budgetBackfill'
import { missingRecurringPeriodStarts } from '@/pages/budgets/utils/budgetPeriods'

/**
 * Creates elapsed recurring budget periods after stale data loads into the page
 */
export function useRecurringBudgetBackfill({
  enabled,
  budgetCards,
  today,
  createBudgetInstance,
  refetchBudgets,
}: {
  enabled: boolean
  budgetCards: BudgetCardViewModel[]
  today: string
  createBudgetInstance: (payload: CreateBudgetPayload) => Promise<unknown>
  refetchBudgets: () => Promise<unknown>
}) {
  const backfilledKeys = useRef(new Set<string>())

  useEffect(() => {
    if (!enabled) return

    // Remember attempted base/start pairs so rerenders do not duplicate mutation attempts
    const missingPeriods = budgetCards
      .flatMap(({ baseBudget, latestPeriod }) => {
        if (!latestPeriod) return []

        // Archiving pauses period generation on the backend, so the client must not recreate the skipped periods
        if (baseBudget.is_archived) return []

        // A read-only budget takes no new period, so the client leaves its schedule where it stopped
        if (baseBudget.read_only_reason) return []
        return missingRecurringPeriodStarts(baseBudget, latestPeriod, today).map((periodStart) => ({
          key: `${baseBudget.id}:${periodStart}`,
          baseBudgetId: baseBudget.id,
          period_start: periodStart,
          overall_limit: latestPeriod.overall_limit,
        }))
      })
      .filter((period) => {
        if (backfilledKeys.current.has(period.key)) return false
        backfilledKeys.current.add(period.key)
        return true
      })

    if (missingPeriods.length === 0) return

    let cancelled = false

    /**
     * Creates the missing periods, then reads the budgets again when any changed
     */
    async function backfillPeriods() {
      const shouldRefetch = await createMissingPeriods(missingPeriods, createBudgetInstance)
      if (!cancelled && shouldRefetch) {
        await refetchBudgets()
      }
    }

    void backfillPeriods()

    return () => {
      cancelled = true
    }
  }, [budgetCards, createBudgetInstance, enabled, refetchBudgets, today])
}
