/**
 * Guards the Bank sync line on the account page's identity card. A property or vehicle account can never be
 * linked to a bank, so the line would only lead to a link it can't have. These tests catch the line
 * returning there, and going missing from an account that can be linked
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

// Bank sync is offered on this server and the account has no link
vi.mock('@/pages/accounts/detail/components/bank-link/useAccountBankLink', () => ({
  useAccountBankLink: () => ({
    status: createStatus({ link: null }),
    statusError: null,
    providers: createProviders(),
    shown: true,
    syncLabel: { label: 'No bank link', tone: 'off', pulse: false, details: [] },
    ownPersonal: true,
  }),
}))
vi.mock('@/api/bank-sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/bank-sync')>()),
  useBankConnections: () => ({ data: [] }),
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

describe('the Bank sync line on the identity card', () => {
  it.each(['property', 'vehicle'] as const)('is left out for a %s account', (accountType) => {
    const markup = renderCard(accountType)

    expect(markup).toContain('Credit limit')
    expect(markup).not.toContain('Bank sync')
    expect(markup).not.toContain('No bank link')
  })

  it('shows for an account that can be linked', () => {
    const markup = renderCard('checking')

    expect(markup).toContain('Bank sync')
    expect(markup).toContain('No bank link')
  })
})
