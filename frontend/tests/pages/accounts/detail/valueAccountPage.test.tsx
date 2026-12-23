/**
 * Guards what the account page leaves out and swaps for a property or vehicle account
 *
 * Such an account changes only as its value is updated. These tests catch its page offering Add
 * transaction or Import again, showing the spending and cash flow cards, or losing Update value, and catch
 * any of that reaching an account that holds money. The page's parts are stand-ins that note what they are
 * given, so the page's own conditions decide
 */
import { MemoryRouter, Route, Routes } from 'react-router'
import { renderToStaticMarkup } from 'react-dom/server'
import { PencilLine } from 'lucide-react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '@/api/accounts'
import { createAccount } from '@tests/pages/accounts/detail/components/bank-link/fixtures'

const page = vi.hoisted(() => ({
  account: undefined as unknown,
  accounts: [] as unknown[],
  drawn: [] as string[],
  props: {} as Record<string, Record<string, unknown>>,
}))

/** A stand-in that notes it was drawn and what it was given */
const standIn = vi.hoisted(() => (name: string) => (props: Record<string, unknown>) => {
  page.drawn.push(name)
  page.props[name] = props
  return null
})

vi.mock('@/api/accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/accounts')>()),
  useAccount: () => ({ data: page.account, error: null }),
  useAccounts: () => ({ data: page.accounts }),
  useForgetDeletedAccount: () => () => {},
}))
vi.mock('@/api/bank-sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/bank-sync')>()),
  useBankProviders: () => ({ data: undefined, error: null }),
}))
vi.mock('@/api/transaction-imports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/transaction-imports')>()),
  useImportSources: () => ({ data: undefined }),
}))
vi.mock('@/api/tax-advantaged-categories', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/tax-advantaged-categories')>()),
  useTaxAdvantagedCategory: () => ({ data: undefined, error: null }),
}))
vi.mock('@/hooks/useCurrencyGuard', () => ({ useCurrencyGuard: () => (open: () => void) => open() }))
vi.mock('@/pages/accounts/detail/hooks/useSkeletonVisibility', () => ({
  useSkeletonVisibility: (loading: boolean) => loading,
}))
vi.mock('@/components/bank-link-flow/Modal', () => ({ BankLinkFlowModal: standIn('link flow') }))
vi.mock('@/pages/accounts/detail/components/identity/Card', () => ({ default: standIn('identity') }))
vi.mock('@/pages/accounts/detail/components/LoadingSkeleton', () => ({ default: standIn('placeholder') }))
vi.mock('@/pages/accounts/detail/components/balance-chart/Card', () => ({ default: standIn('chart') }))
vi.mock('@/pages/accounts/detail/components/edit-identity/Modal', () => ({ default: standIn('edit account') }))
vi.mock('@/pages/accounts/detail/components/monthly-cash-flow/Card', () => ({ default: standIn('cash flow') }))
vi.mock('@/pages/accounts/detail/components/spending-breakdown/TopCategoriesCard', () => ({
  TopCategoriesBySpendingCard: standIn('top categories'),
}))
vi.mock('@/pages/accounts/detail/components/spending-breakdown/TopMerchantsCard', () => ({
  TopMerchantsBySpendingCard: standIn('top merchants'),
}))
vi.mock('@/pages/accounts/detail/components/update-value/Modal', () => ({ UpdateValueModal: standIn('update value') }))
vi.mock('@/components/transactions/ListSection', () => ({ default: standIn('transactions') }))
vi.mock('@/components/transactions/transaction-modal/Modal', () => ({ default: standIn('transaction form') }))

import AccountDetailPage from '@/pages/accounts/detail/AccountDetailPage'

const SPENDING_CARDS = ['top categories', 'top merchants', 'cash flow']

/** Draws the page of `account`, still loading when `loaded` is false, with the accounts list already read */
function renderPage(account: Account, loaded = true) {
  page.account = loaded ? account : undefined
  page.accounts = [account]
  renderToStaticMarkup(
    <MemoryRouter initialEntries={[`/accounts/${account.id}`]}>
      <Routes>
        <Route path="/accounts/:accountId" element={<AccountDetailPage />} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  page.drawn = []
  page.props = {}
})

describe.each(['property', 'vehicle'] as const)('the page of a %s account', (type) => {
  const account = createAccount({ account_type: type })

  it('offers Update value, with a pencil and never a plus, in place of Add transaction', () => {
    renderPage(account)

    expect(page.props.transactions.createLabel).toBe('Update value')
    expect(page.props.transactions.CreateIcon).toBe(PencilLine)
    expect(page.drawn).toContain('update value')
  })

  it('offers no import', () => {
    renderPage(account)

    expect(page.props.transactions.onImport).toBeUndefined()
  })

  it('leaves out the spending and cash flow cards', () => {
    renderPage(account)

    expect(page.drawn).toContain('chart')
    for (const card of SPENDING_CARDS) expect(page.drawn).not.toContain(card)
  })

  it('keeps no room for those cards while the account loads', () => {
    renderPage(account, false)

    expect(page.props.placeholder.showsCashFlow).toBe(false)
  })
})

describe('the page of an account that holds money', () => {
  const account = createAccount()

  it('offers Add transaction and Import, and shows the spending and cash flow cards', () => {
    renderPage(account)

    // Nothing passed leaves the list its own Add transaction label and plus
    expect(page.props.transactions.createLabel).toBeUndefined()
    expect(page.props.transactions.CreateIcon).toBeUndefined()
    expect(page.props.transactions.onImport).toBeTypeOf('function')
    expect(page.drawn).toEqual(expect.arrayContaining(SPENDING_CARDS))
    expect(page.drawn).not.toContain('update value')
  })

  it('keeps room for those cards while the account loads', () => {
    renderPage(account, false)

    expect(page.props.placeholder.showsCashFlow).toBe(true)
  })
})
