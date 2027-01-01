/**
 * Covers a bank connection's dialogue in Settings while the user may only read their data
 *
 * These tests catch Rename, Disconnect or Reconnect staying live once the server says the data is
 * read-only, and any of them held back for a user who may change their data. Reconnect only shows on a
 * connection whose credential the bank rejected, so it has its own case
 */
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ToastContext, type ToastValue } from '@/contexts/ToastContext'
import { createConnection } from '@tests/pages/accounts/detail/components/bank-link/fixtures'

// The crossfade needs a browser to mount, so a button's content is drawn without its animated layers
vi.mock('@/components/loading/Crossfade', () => ({ Crossfade: ({ children }: { children: unknown }) => children }))
vi.mock('@/components/modal/Shell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/modal/Shell')>()),
  ModalShell: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div>{children}</div> : null),
}))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', tz: 'America/Toronto', base_currency: 'CAD' }, accessToken: 'token' }),
}))

import { ConnectionModal } from '@/pages/settings/components/bank-connections-section/ConnectionModal'
import { expectHeldBack, expectOpen, READ_ONLY_NOTICE, renderWithProfile } from '@tests/hooks/readOnlyFixtures'

const TOAST: ToastValue = { showToast: vi.fn(), dismissToast: vi.fn() }

function render(status: 'active' | 'credential_rejected', notice: typeof READ_ONLY_NOTICE | null) {
  return renderWithProfile(
    <ToastContext.Provider value={TOAST}>
      <ConnectionModal
        open
        connection={createConnection({ status })}
        accountNameFor={() => undefined}
        onReconnect={() => {}}
        onSetUpAccounts={() => {}}
        onClose={() => {}}
        onExitComplete={() => {}}
        onDisconnected={() => {}}
      />
    </ToastContext.Provider>,
    notice,
  )
}

describe('a bank connection dialogue', () => {
  it('holds Rename and Disconnect back with the reason while the user may only read', () => {
    const markup = render('active', READ_ONLY_NOTICE)

    expectHeldBack(markup, 'Rename')
    expectHeldBack(markup, 'Disconnect')
    expectHeldBack(markup, 'Set up accounts')
    expectHeldBack(markup, 'Match balances')
  })

  it('holds Reconnect back with the reason on a rejected connection while the user may only read', () => {
    expectHeldBack(render('credential_rejected', READ_ONLY_NOTICE), 'Reconnect')
  })

  it('leaves Rename, Disconnect and Reconnect open for a user who may change data', () => {
    const active = render('active', null)
    const rejected = render('credential_rejected', null)

    expectOpen(active, 'Rename')
    expectOpen(active, 'Disconnect')
    expectOpen(rejected, 'Reconnect')
    expect(active).not.toContain('Your data is read-only')
  })
})
