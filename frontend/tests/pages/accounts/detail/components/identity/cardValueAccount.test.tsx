/**
 * Guards what the account page's identity card leaves out for a property or vehicle account. Nothing is
 * borrowed on one and it can never be linked to a bank, so its card has no Credit limit or Bank sync line.
 * These tests catch either line returning there, and going missing from an account it applies to
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderWithProfile } from '@tests/hooks/readOnlyFixtures'
import { describe, expect, it, vi } from 'vitest'
import type { AccountType } from '@/api/accounts/types'
import {
  createAccount,
  createProviders,
  createStatus,
} from '@tests/pages/accounts/detail/components/bank-link/fixtures'

vi.mock('@/hooks/useMoneyFormatters', () => ({
  useMoneyFormatters: () => ({ formatCurrency: (amount: number) => `${amount}`, currencies: [] }),
}))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', tz: 'America/Toronto', base_currency: 'CAD' }, accessToken: 'token' }),
}))

// Bank sync is offered on this server and the account has no link
vi.mock('@/api/bank-sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/bank-sync')>()),
  useBankConnections: () => ({ data: [] }),
  useBankProviders: () => ({ data: createProviders() }),
  useAccountBankStatus: () => ({ data: createStatus(), error: null }),
}))

import AccountIdentityCard from '@/pages/accounts/detail/components/identity/Card'

function renderCard(accountType: AccountType): string {
  return renderWithProfile(
    <QueryClientProvider client={new QueryClient()}>
      <AccountIdentityCard
        account={createAccount({ account_type: accountType })}
        linkedTaxAdvantagedCategory={undefined}
        linkedTaxAdvantagedCategoryError={null}
        onEdit={() => {}}
        onOpenBankSync={() => {}}
      />
    </QueryClientProvider>,
  )
}

describe.each(['property', 'vehicle'] as const)('the identity card of a %s account', (accountType) => {
  it('has no Bank sync line', () => {
    const markup = renderCard(accountType)

    expect(markup).toContain('Currency')
    expect(markup).not.toContain('Bank sync')
    expect(markup).not.toContain('No bank link')
  })

  it('has no Credit limit line', () => {
    const markup = renderCard(accountType)

    expect(markup).toContain('Currency')
    expect(markup).not.toContain('Credit limit')
    expect(markup).not.toContain('Not set')
  })
})

describe('the identity card of an account that holds money', () => {
  it('shows both lines', () => {
    const markup = renderCard('checking')

    expect(markup).toContain('Credit limit')
    expect(markup).toContain('Bank sync')
    expect(markup).toContain('No bank link')
  })
})
