/**
 * Covers a bank connection's dialogue in Settings while the account needs two-factor sign-in
 *
 * These tests catch Reconnect left live on a rejected connection, or held back for another reason,
 * while the server would refuse it, and Disconnect held back, since disconnecting is the other way out
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { bankSyncKeys, userKeys } from '@/api/cache/queryKeys'
import { SECURITY_SETTINGS_PATH, TWO_FACTOR_REQUIRED_REASON } from '@/components/bank-link-flow/constants'
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext'
import { ToastContext, type ToastValue } from '@/contexts/ToastContext'
import { buttonTagNamed } from '@tests/hooks/readOnlyFixtures'
import { createConnection, createProviders } from '@tests/pages/accounts/detail/components/bank-link/fixtures'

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

const TOAST: ToastValue = { showToast: vi.fn(), dismissToast: vi.fn() }

function render(twoFactorRequired: boolean): string {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  client.setQueryData(userKeys.profile(), { read_only: null })
  client.setQueryData(bankSyncKeys.providers(), { ...createProviders(), two_factor_required: twoFactorRequired })
  const auth = { user: null, accessToken: 'token', loading: false, setUser: vi.fn() } as unknown as AuthContextValue
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={auth}>
        <ToastContext.Provider value={TOAST}>
          <MemoryRouter>
            <ConnectionModal
              open
              connection={createConnection({ status: 'credential_rejected' })}
              accountNameFor={() => undefined}
              onReconnect={() => {}}
              onSetUpAccounts={() => {}}
              onClose={() => {}}
              onExitComplete={() => {}}
              onDisconnected={() => {}}
            />
          </MemoryRouter>
        </ToastContext.Provider>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
}

/** The text of the element the button names as its description */
function descriptionOf(markup: string, name: string): string {
  const id = /aria-describedby="([^"]+)"/.exec(buttonTagNamed(markup, name))?.[1]
  if (!id) return ''
  const after = markup.split(`id="${id}"`)[1] ?? ''
  return after.slice(after.indexOf('>') + 1, after.indexOf('<'))
}

describe('a rejected bank connection dialogue', () => {
  it('holds Reconnect back with the two-factor reason, and leaves Disconnect open', () => {
    const markup = render(true)

    expect(buttonTagNamed(markup, 'Reconnect')).toContain('aria-disabled="true"')
    expect(descriptionOf(markup, 'Reconnect')).toBe(TWO_FACTOR_REQUIRED_REASON)
    expect(buttonTagNamed(markup, 'Disconnect')).not.toContain('aria-disabled="true"')
    expect(markup).toContain('Reconnecting needs two-factor sign-in first.')
    expect(markup).toContain(`href="${SECURITY_SETTINGS_PATH}"`)
  })

  it('leaves Reconnect open once the account has two-factor sign-in, asking only to reconnect', () => {
    const markup = render(false)
    expect(buttonTagNamed(markup, 'Reconnect')).not.toContain('aria-disabled="true"')
    expect(markup).toContain('Please reconnect to pick up where syncing left off.')
    expect(markup).not.toContain(`href="${SECURITY_SETTINGS_PATH}"`)
  })
})
