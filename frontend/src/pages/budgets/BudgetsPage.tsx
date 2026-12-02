import { useCallback, useMemo, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { Plus } from 'lucide-react'
import { useSearchParams } from 'react-router'
import {
  useBaseBudgets,
  useCreateBudgetInstance,
  useLatestBudgetPeriods,
  useLatestBudgetUtilizations,
  type CreateBudgetPayload,
} from '@/api/budgets'
import { useCategories } from '@/api/categories'
import { useCurrencies } from '@/api/currency'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { useAuth } from '@/hooks/useAuth'
import { useCurrencyGuard } from '@/hooks/useCurrencyGuard'
import { useMinimumVisibleFlag } from '@/hooks/useMinimumVisibleFlag'
import { useReadOnlyReason } from '@/hooks/useReadOnlyReason'
import BudgetCardsSection from '@/pages/budgets/components/budget-cards/Section'
import BudgetArchivedSection from '@/pages/budgets/components/budget-cards/ArchivedSection'
import BudgetCreateModal from '@/pages/budgets/components/budget-editor-modal/CreateModal'
import BudgetDetailsModal from '@/pages/budgets/components/budget-details-modal/Modal'
import { useBudgetCards } from '@/pages/budgets/hooks/useBudgetCards'
import { countOwnedBaseBudgets, getBudgetCountLimitReason } from '@/utils/budgetLimits'
import { useRecurringBudgetBackfill } from '@/pages/budgets/hooks/useRecurringBudgetBackfill'
import type { BudgetCardViewModel } from '@/pages/budgets/types'
import { getTodayYmd, resolveTimeZone } from '@/utils/date'
import { LOADING_ANIMATION_MIN_MS } from '@/utils/timing'

/**
 * Coordinates budget data loading, URL selection, recurring backfill, and modal workflows
 */
export default function BudgetsPage() {
  const { user } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const { data: categories, isLoading: categoriesLoading } = useCategories()
  const { data: currencies } = useCurrencies()
  const baseBudgetsQuery = useBaseBudgets()
  const latestPeriodsQuery = useLatestBudgetPeriods()
  const latestUtilizationsQuery = useLatestBudgetUtilizations()
  const createBackfillBudget = useCreateBudgetInstance()
  const requireCurrencies = useCurrencyGuard()
  const readOnlyReason = useReadOnlyReason()
  const [createOpen, setCreateOpen] = useState(false)
  const budgetParam = searchParams.get('budget')
  const [budgetDetailsSnapshot, setBudgetDetailsSnapshot] = useState<BudgetCardViewModel | null>(null)
  const selectedBudgetId = budgetParam
  const defaultCurrency = user?.base_currency ?? currencies?.[0]?.id ?? 'USD'
  const userTimeZone = resolveTimeZone(user?.tz)
  const today = useMemo(() => getTodayYmd(userTimeZone), [userTimeZone])
  const categoryById = useMemo(
    () => new Map((categories ?? []).map((category) => [category.id, category.name])),
    [categories],
  )
  const budgetCards = useBudgetCards({
    baseBudgets: baseBudgetsQuery.data,
    latestPeriods: latestPeriodsQuery.data,
    categoryById,
  })
  const activeBudgetCards = useMemo(() => budgetCards.filter((card) => !card.baseBudget.is_archived), [budgetCards])
  const archivedBudgetCards = useMemo(() => budgetCards.filter((card) => card.baseBudget.is_archived), [budgetCards])
  const latestUtilizationByBudgetId = useMemo(
    () => new Map((latestUtilizationsQuery.data ?? []).map((utilization) => [utilization.budget_id, utilization])),
    [latestUtilizationsQuery.data],
  )
  // Cards need all three answers to be right, so a card from the first two waits for the third. Once they
  // are held a fetch updates the cards in place, and only a list with no cards to show waits for its answer
  const budgetsLoading = useMinimumVisibleFlag(
    baseBudgetsQuery.isPending ||
      latestPeriodsQuery.isPending ||
      latestUtilizationsQuery.isPending ||
      (budgetCards.length === 0 &&
        (baseBudgetsQuery.isFetching || latestPeriodsQuery.isFetching || latestUtilizationsQuery.isFetching)),
    LOADING_ANIMATION_MIN_MS,
  )
  const budgetsError = baseBudgetsQuery.isError || latestPeriodsQuery.isError || latestUtilizationsQuery.isError
  const selectedBudget = budgetCards.find(({ baseBudget }) => baseBudget.id === selectedBudgetId)
  const visibleBudgetDetails =
    selectedBudget ?? (budgetDetailsSnapshot?.baseBudget.id === selectedBudgetId ? budgetDetailsSnapshot : null)
  // The snapshot is what stays mounted while the panel animates out, after the URL has already dropped the
  // selection, so the contents do not vanish mid-exit
  const detailsBudget = visibleBudgetDetails ?? budgetDetailsSnapshot

  /**
   * Stores a selected-budget snapshot before syncing the detail modal to the URL
   */
  const openBudget = (budget: BudgetCardViewModel) => {
    setBudgetDetailsSnapshot(budget)
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.set('budget', budget.baseBudget.id)
      return next
    })
  }

  /**
   * Clears the selected-budget URL state, holding the budget itself until the panel has finished leaving
   */
  const closeBudget = () => {
    // Taken here rather than at open, since arriving on the URL directly never goes through openBudget and
    // would otherwise leave the panel with nothing to render on the way out
    setBudgetDetailsSnapshot(visibleBudgetDetails)
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.delete('budget')
      return next
    })
  }

  const createBudgetInstance = useCallback(
    (payload: CreateBudgetPayload) => createBackfillBudget.mutateAsync(payload),
    [createBackfillBudget],
  )
  const refetchBudgets = useCallback(() => latestPeriodsQuery.refetch(), [latestPeriodsQuery])

  useRecurringBudgetBackfill({
    // Wait for both budget queries to settle so backfill never acts on the stale pre-archive periods that
    // linger between an unarchive and its refetch. Acting on them would recreate the suppressed gap periods.
    // A user who may only read their data gets no new periods, since the server refuses each one
    enabled: Boolean(user) && !readOnlyReason && !baseBudgetsQuery.isFetching && !latestPeriodsQuery.isFetching,
    budgetCards,
    today,
    createBudgetInstance,
    refetchBudgets,
  })

  return (
    <div>
      <div className="mb-6 flex flex-col gap-4 min-[750px]:flex-row min-[750px]:items-end min-[750px]:justify-between">
        <header className="app-page-header mb-0 min-w-0">
          <h1 className="app-page-title">Budgets</h1>
          <p className="app-page-description">Plan ahead and keep your spending in check.</p>
        </header>
        <DisabledReasonButton
          className="app-primary-button w-full min-[750px]:w-auto"
          disabledReason={readOnlyReason ?? getBudgetCountLimitReason(countOwnedBaseBudgets(baseBudgetsQuery.data))}
          onClick={() => requireCurrencies(() => setCreateOpen(true))}
        >
          <Plus size={18} aria-hidden />
          New budget
        </DisabledReasonButton>
      </div>

      <BudgetCardsSection
        budgetCards={activeBudgetCards}
        latestUtilizationByBudgetId={latestUtilizationByBudgetId}
        loading={budgetsLoading}
        error={budgetsError && !budgetsLoading}
        formOptionsLoading={categoriesLoading}
        onOpenBudget={openBudget}
      />

      <AnimatePresence initial={false}>
        {!budgetsLoading && archivedBudgetCards.length > 0 && (
          <BudgetArchivedSection
            budgetCards={archivedBudgetCards}
            latestUtilizationByBudgetId={latestUtilizationByBudgetId}
            onOpenBudget={openBudget}
          />
        )}
      </AnimatePresence>

      {/* The New budget button refuses the click while the currency table is missing, so this only ever
          opens with the table in hand */}
      <BudgetCreateModal
        key={`${defaultCurrency}-${userTimeZone}`}
        open={createOpen}
        categories={categories ?? []}
        currencies={currencies ?? []}
        defaultCurrency={defaultCurrency}
        timeZone={userTimeZone}
        onClose={() => setCreateOpen(false)}
        onCreated={() => undefined}
      />

      {/* Opens without the currency table, since everything the details view shows comes from the budget
          itself. Only the editor nested inside needs the table, and it stands its limit down instead. The
          snapshot outlives the URL change, so it also keeps the panel's contents in place while it leaves */}
      {detailsBudget && (
        <BudgetDetailsModal
          key={detailsBudget.baseBudget.id}
          open={Boolean(visibleBudgetDetails)}
          baseBudget={detailsBudget.baseBudget}
          latestPeriod={detailsBudget.latestPeriod}
          categories={categories ?? []}
          currencies={currencies ?? []}
          categoryById={categoryById}
          initialLatestUtilization={
            detailsBudget.latestPeriod ? latestUtilizationByBudgetId.get(detailsBudget.latestPeriod.id) : undefined
          }
          today={today}
          onClose={closeBudget}
          onExitComplete={() => setBudgetDetailsSnapshot(null)}
          onDeleted={() => {
            void baseBudgetsQuery.refetch()
            void latestPeriodsQuery.refetch()
            void latestUtilizationsQuery.refetch()
          }}
          onSaved={() => {
            void baseBudgetsQuery.refetch()
            void latestPeriodsQuery.refetch()
            void latestUtilizationsQuery.refetch()
          }}
        />
      )}
    </div>
  )
}
