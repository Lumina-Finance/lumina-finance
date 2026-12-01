/**
 * Covers the Budgets page while the user may only read their data
 *
 * These tests catch New budget staying live once the server says the data is read-only, and the page
 * still creating elapsed recurring periods on its own, for the server to refuse one by one. Both are held
 * back only for that user. The queries are settled stand-ins, so the page's own conditions decide
 */
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const backfill = vi.hoisted(() => ({ enabled: undefined as boolean | undefined }))
vi.mock('@/pages/budgets/hooks/useRecurringBudgetBackfill', () => ({
  useRecurringBudgetBackfill: ({ enabled }: { enabled: boolean }) => {
    backfill.enabled = enabled
  },
}))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', tz: 'America/Toronto', base_currency: 'CAD' }, accessToken: 'token' }),
}))
vi.mock('@/hooks/useCurrencyGuard', () => ({ useCurrencyGuard: () => (open: () => void) => open() }))
vi.mock('@/hooks/useMinimumVisibleFlag', () => ({ useMinimumVisibleFlag: (flag: boolean) => flag }))
vi.mock('@/pages/budgets/components/budget-editor-modal/CreateModal', () => ({ default: () => null }))
vi.mock('@/pages/budgets/components/budget-details-modal/Modal', () => ({ default: () => null }))
vi.mock('@/pages/budgets/components/budget-cards/Section', () => ({ default: () => null }))
vi.mock('@/pages/budgets/components/budget-cards/ArchivedSection', () => ({ default: () => null }))

const settled = { data: [], isPending: false, isFetching: false, isError: false, refetch: async () => undefined }
vi.mock('@/api/budgets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/budgets')>()),
  useBaseBudgets: () => settled,
  useLatestBudgetPeriods: () => settled,
  useLatestBudgetUtilizations: () => settled,
  useCreateBudgetInstance: () => ({ mutateAsync: async () => undefined }),
}))
vi.mock('@/api/categories', () => ({ useCategories: () => ({ data: [], isLoading: false }) }))
vi.mock('@/api/currency', () => ({ useCurrencies: () => ({ data: [] }) }))

import BudgetsPage from '@/pages/budgets/BudgetsPage'
import { buttonTagNamed, expectHeldBack, READ_ONLY_NOTICE, renderWithProfile } from '@tests/hooks/readOnlyFixtures'

function render(notice: typeof READ_ONLY_NOTICE | null) {
  return renderWithProfile(
    <MemoryRouter>
      <BudgetsPage />
    </MemoryRouter>,
    notice,
  )
}

beforeEach(() => {
  backfill.enabled = undefined
})

describe('the budgets page', () => {
  it('holds New budget back and switches the recurring backfill off while the user may only read', () => {
    const markup = render(READ_ONLY_NOTICE)

    expectHeldBack(markup, 'New budget')
    expect(backfill.enabled).toBe(false)
  })

  it('leaves New budget open and the recurring backfill on for a user who may change data', () => {
    const markup = render(null)

    expect(buttonTagNamed(markup, 'New budget')).not.toContain('aria-disabled="true"')
    expect(backfill.enabled).toBe(true)
  })
})
