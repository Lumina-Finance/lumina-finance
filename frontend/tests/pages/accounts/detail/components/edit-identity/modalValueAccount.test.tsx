/**
 * Guards what Edit account changes for a property or vehicle account. The account can't join a
 * tax-advantaged category, so the field is left out unless an older link is still there to remove. It can
 * never be linked to a bank, so it has no Bank link section, and archiving warns about its value. These
 * tests catch the field or the section returning, an old link being stuck, and the warning going back to
 * "balance"
 */
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '@/api/accounts'
import { ToastContext, type ToastValue } from '@/contexts/ToastContext'
import {
  createAccount,
  createProviders,
  createStatus,
} from '@tests/pages/accounts/detail/components/bank-link/fixtures'

const archive = vi.hoisted(() => ({
  figure: undefined as string | undefined,
  sectionNumber: undefined as string | undefined,
}))
vi.mock('@/pages/accounts/detail/components/edit-identity/sections/ArchiveSection', () => ({
  AccountArchiveSection: ({ figure, sectionNumber }: { figure: string; sectionNumber: string }) => {
    archive.figure = figure
    archive.sectionNumber = sectionNumber
    return null
  },
}))
// The crossfade needs a browser to mount, so a button's content is drawn without its animated layers
vi.mock('@/components/loading/Crossfade', () => ({ Crossfade: ({ children }: { children: unknown }) => children }))
vi.mock('@/components/modal/Shell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/modal/Shell')>()),
  ModalShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
// Closed throughout, and their shell reads the open modals through a store with no server snapshot
vi.mock('@/components/reference-modals/InstitutionModal', () => ({ default: () => null }))
// Bank sync is offered on this server and the account has no link
vi.mock('@/api/bank-sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/bank-sync')>()),
  useBankProviders: () => ({ data: createProviders() }),
  useAccountBankStatus: () => ({ data: createStatus(), error: null }),
}))
vi.mock('@/pages/accounts/detail/components/bank-link/Section', () => ({ BankLinkSection: () => 'Bank link' }))
vi.mock('@/api/currency', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/currency')>()),
  useCurrencies: () => ({ data: [{ id: 'CAD', name: 'Canadian Dollar', symbol: '$', minor_unit_exponent: 2 }] }),
}))
vi.mock('@/api/tax-advantaged-categories', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/tax-advantaged-categories')>()),
  useTaxAdvantagedCategories: () => ({ data: [], error: null, isError: false }),
}))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', tz: 'America/Toronto', base_currency: 'CAD' }, accessToken: 'token' }),
}))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  authenticatedFetch: vi.fn(() => Promise.reject(new Error('The dialogue sent a request while rendering'))),
}))

import EditAccountIdentityModal from '@/pages/accounts/detail/components/edit-identity/Modal'
import { renderWithProfile } from '@tests/hooks/readOnlyFixtures'

const TOAST: ToastValue = { showToast: vi.fn(), dismissToast: vi.fn() }
const FIELD = 'Tax-advantaged category'

function renderDialogue(account: Account): string {
  return renderWithProfile(
    <ToastContext.Provider value={TOAST}>
      <MemoryRouter>
        <EditAccountIdentityModal
          open
          account={account}
          onClose={() => {}}
          onDeleteStarted={() => {}}
          onDeleted={() => {}}
          onDeleteFailed={() => {}}
        />
      </MemoryRouter>
    </ToastContext.Provider>,
  )
}

beforeEach(() => {
  archive.figure = undefined
  archive.sectionNumber = undefined
})

describe.each(['property', 'vehicle'] as const)('Edit account for a %s account', (accountType) => {
  it('leaves out the tax-advantaged category', () => {
    expect(renderDialogue(createAccount({ account_type: accountType }))).not.toContain(FIELD)
  })

  it('keeps the field where an older link is still there to remove', () => {
    const account = createAccount({ account_type: accountType, tax_advantaged_category_id: 'plan-1' })

    expect(renderDialogue(account)).toContain(FIELD)
  })

  it('leaves out the Bank link section and numbers archiving right after Identity', () => {
    expect(renderDialogue(createAccount({ account_type: accountType }))).not.toContain('Bank link')
    expect(archive.sectionNumber).toBe('02')
  })

  it('has archiving speak of its value', () => {
    renderDialogue(createAccount({ account_type: accountType }))

    expect(archive.figure).toBe('value')
  })
})

describe('Edit account for an account that holds money', () => {
  it('offers the tax-advantaged category and a bank link, and has archiving speak of its balance', () => {
    const markup = renderDialogue(createAccount())

    expect(markup).toContain(FIELD)
    expect(markup).toContain('Bank link')
    expect(archive.sectionNumber).toBe('04')
    expect(archive.figure).toBe('balance')
  })
})
