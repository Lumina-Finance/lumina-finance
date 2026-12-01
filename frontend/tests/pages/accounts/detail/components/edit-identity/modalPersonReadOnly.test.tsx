/**
 * Guards the edit dialogue of an account that takes writes while the user may only read their data
 *
 * The server refuses every change then, so the identity and details sit in a disabled fieldset under a
 * Read-only pill, and Save changes, Delete account and the archive switch are held back with the reason.
 * These tests catch any of them left live, and the dialogue held back for a user who may change data
 */
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { Account } from '@/api/accounts'
import { ToastContext, type ToastValue } from '@/contexts/ToastContext'
import { createAccount } from '@tests/pages/accounts/detail/components/bank-link/fixtures'

// The crossfade needs a browser to mount, so a button's content is drawn without its animated layers
vi.mock('@/components/loading/Crossfade', () => ({ Crossfade: ({ children }: { children: unknown }) => children }))
vi.mock('@/components/modal/Shell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/modal/Shell')>()),
  ModalShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
// Closed throughout, and their shell reads the open modals through a store with no server snapshot
vi.mock('@/components/reference-modals/InstitutionModal', () => ({ default: () => null }))
vi.mock('@/pages/accounts/detail/components/bank-link/useAccountBankLink', () => ({
  useAccountBankLink: () => ({ status: undefined, statusError: null, providers: undefined, shown: false }),
}))
vi.mock('@/api/currency', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/currency')>()),
  useCurrencies: () => ({ data: [{ id: 'USD', name: 'US Dollar', symbol: '$', minor_unit_exponent: 2 }] }),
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
import { buttonTagNamed, READ_ONLY_NOTICE, renderWithProfile } from '@tests/hooks/readOnlyFixtures'

const TOAST: ToastValue = { showToast: vi.fn(), dismissToast: vi.fn() }

function renderDialogue(account: Account, notice: typeof READ_ONLY_NOTICE | null): string {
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
    notice,
  ).replaceAll('<!-- -->', '')
}

describe('the edit dialogue while the user may only read their data', () => {
  const account = createAccount()

  it('shows the Read-only pill and disables the fieldset holding the name and details', () => {
    const markup = renderDialogue(account, READ_ONLY_NOTICE)

    expect(markup).toContain('data-testid="read-only-reason-pill"')
    expect(/<fieldset\b[^>]*>/.exec(markup)?.[0]).toContain('disabled=""')
  })

  it('holds Save changes and Delete account back with the reason, still focusable', () => {
    const markup = renderDialogue(account, READ_ONLY_NOTICE)
    const save = /<button\b[^>]*data-testid="account-submit"[^>]*>/.exec(markup)?.[0] ?? ''
    const remove = buttonTagNamed(markup, 'Delete account')

    for (const tag of [save, remove]) {
      expect(tag).toContain('aria-disabled="true"')
      expect(tag).not.toMatch(/\sdisabled=""/)
      expect(tag).toContain('aria-describedby=')
    }
    expect(markup).toContain('Your data is read-only')
  })

  it('holds the archive switch back', () => {
    const markup = renderDialogue(account, READ_ONLY_NOTICE)
    const archive = /<input\b[^>]*role="switch"[^>]*>/.exec(markup)?.[0] ?? ''

    expect(archive).toMatch(/aria-disabled="true"|\sdisabled=""/)
  })

  it('leaves the dialogue open for a user who may change data', () => {
    const markup = renderDialogue(account, null)
    const save = /<button\b[^>]*data-testid="account-submit"[^>]*>/.exec(markup)?.[0] ?? ''

    expect(/<fieldset\b[^>]*>/.exec(markup)?.[0]).not.toContain('disabled')
    expect(markup).not.toContain('read-only-reason-pill')
    expect(save).not.toContain('aria-disabled="true"')
    expect(buttonTagNamed(markup, 'Delete account')).not.toContain('aria-disabled="true"')
    expect(markup).not.toContain('Your data is read-only')
  })
})
