/**
 * Covers what Settings, Bank connections says while the account needs two-factor sign-in before it may
 * use bank sync
 *
 * These tests catch the notice missing, worded for setting up when existing connections are paused or
 * the other way round, its button not reaching Security, and Add a connection left live or given
 * another reason
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { BankConnection, BankProvidersResponse } from '@/api/bank-sync'
import { accountKeys, bankSyncKeys, userKeys } from '@/api/cache/queryKeys'
import { SECURITY_SETTINGS_PATH, TWO_FACTOR_REQUIRED_REASON } from '@/components/bank-link-flow/constants'
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext'
import { createConnection, createProviders } from '@tests/pages/accounts/detail/components/bank-link/fixtures'
import { buttonTagNamed } from '@tests/hooks/readOnlyFixtures'

// The section renders from what the cache holds, so a request sent while rendering fails the test
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  authenticatedFetch: vi.fn(() => Promise.reject(new Error('The section sent a request while rendering'))),
}))

// Closed throughout, and their shell reads the open modals through a store a static render can't read
vi.mock('@/pages/settings/components/bank-connections-section/ConnectModal', () => ({ ConnectModal: () => null }))
vi.mock('@/pages/settings/components/bank-connections-section/ConnectionModal', () => ({ ConnectionModal: () => null }))

// Saves through a message in the corner a static render has no provider for, and says nothing about two-factor sign-in
vi.mock('@/pages/settings/components/bank-connections-section/SyncTimeSetting', () => ({ SyncTimeSetting: () => null }))

import { BankConnectionsSection } from '@/pages/settings/components/bank-connections-section/Section'

const SETUP_NOTICE = 'Bank sync needs two-factor sign-in. Please add an authenticator app or a passkey first.'
const PAUSED_NOTICE =
  'Bank sync is paused until you set up two-factor sign-in. Please add an authenticator app or a passkey to sync your accounts again.'

function render(providers: BankProvidersResponse, connections: BankConnection[]): string {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  client.setQueryData(userKeys.profile(), { read_only: null })
  client.setQueryData(bankSyncKeys.providers(), providers)
  client.setQueryData(bankSyncKeys.connections(), connections)
  client.setQueryData(accountKeys.list(), [])
  const auth = { user: null, accessToken: 'token', loading: false, setUser: vi.fn() } as unknown as AuthContextValue
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={auth}>
        <MemoryRouter>
          <BankConnectionsSection />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>,
  )
}

// The notice's action is a link styled as the callout's button, so its tag is found by its text
function securityLink(markup: string): string {
  const [before] = markup.split('Set up two-factor sign-in</a>')
  return before.slice(before.lastIndexOf('<a'))
}

describe('the Bank connections section while two-factor sign-in is needed', () => {
  it('asks a user with no connection to set it up first, and holds Add a connection back with the reason', () => {
    const markup = render(createProviders({ two_factor_required: true }), [])

    expect(markup).toContain(SETUP_NOTICE)
    expect(markup).not.toContain(PAUSED_NOTICE)
    expect(securityLink(markup)).toContain(`href="${SECURITY_SETTINGS_PATH}"`)
    const add = buttonTagNamed(markup, 'Add a connection')
    expect(add).toContain('aria-disabled="true"')
    expect(markup).toContain(TWO_FACTOR_REQUIRED_REASON)
  })

  it('tells a user with connections that bank sync is paused', () => {
    const markup = render(createProviders({ two_factor_required: true }), [createConnection()])

    expect(markup).toContain(PAUSED_NOTICE)
    expect(markup).not.toContain(SETUP_NOTICE)
    expect(securityLink(markup)).toContain(`href="${SECURITY_SETTINGS_PATH}"`)
  })

  it('shows no notice and leaves Add a connection live once two-factor sign-in is set up', () => {
    const markup = render(createProviders(), [createConnection()])

    expect(markup).not.toContain('two-factor sign-in')
    expect(buttonTagNamed(markup, 'Add a connection')).not.toContain('aria-disabled="true"')
  })
})
