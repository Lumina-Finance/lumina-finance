/**
 * Guards the reason Sync now is held back for, shared by the section's button and the identity card's
 * icon. A read-only account takes nothing from its bank, so its reason comes before any other, and an
 * account that takes writes keeps the reason its link gives. A limit that has paused Sync now comes
 * after the read-only reasons and before the link's own, in the server's own sentence
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BankConnection } from '@/api/bank-sync'
import { actionStatusKeys, userKeys } from '@/api/cache/queryKeys'
import type { ReadOnlyNotice } from '@/api/user/types'
import { ToastContext, type ToastValue } from '@/contexts/ToastContext'
import { READ_ONLY_REASON } from '@/hooks/useReadOnlyReason'
import { useSyncNow } from '@/pages/accounts/detail/components/bank-link/useSyncNow'
import { withReadOnlyProfile } from '@tests/hooks/readOnlyFixtures'
import { createConnection, createLink, createProviders } from './fixtures'

// The status read only needs the sign-in's token to send a request, and none is sent while rendering
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ accessToken: 'token' }) }))

const TOAST: ToastValue = { showToast: vi.fn(), dismissToast: vi.fn() }
const PAUSED_BY_A_LIMIT = 'Sync now is paused for this account'
const READ_ONLY_NOTICE: ReadOnlyNotice = {
  title: 'Changes are paused',
  reason: 'This profile is being moved',
  link_label: null,
  link_url: null,
}
const REASON = 'Records in USD are read-only. They can be archived or deleted'

// Every request spent until 3 hours from the tests' clock, so the link holds Sync now back on its own
const SPENT = createConnection({
  request_budget: { limit: 20, used: 20, available_again_at: '2026-10-05T19:00:00Z', held_by_provider: false },
})

function Probe({ connection, readOnlyReason }: { connection: BankConnection; readOnlyReason?: string | null }) {
  const { block } = useSyncNow(createLink(), connection, createProviders(), readOnlyReason)
  return <output>{block ?? 'open'}</output>
}

function blockFor(connection: BankConnection, readOnlyReason?: string | null): string {
  return renderToStaticMarkup(
    withReadOnlyProfile(
      <QueryClientProvider client={new QueryClient()}>
        <ToastContext.Provider value={TOAST}>
          <Probe connection={connection} readOnlyReason={readOnlyReason} />
        </ToastContext.Provider>
      </QueryClientProvider>,
    ),
  )
    .replace(/^<output>|<\/output>$/g, '')
    .replaceAll('&#x27;', "'")
}

/** The reason once the server has answered that a limit pauses Sync now, and the profile holds the notice if one is given */
function blockForPausedByLimit(
  connection: BankConnection,
  readOnlyReason?: string | null,
  personNotice: ReadOnlyNotice | null = null,
): string {
  const client = new QueryClient()
  client.setQueryData(userKeys.profile(), { read_only: personNotice })
  client.setQueryData(actionStatusKeys.action('sync_now'), {
    actions: { sync_now: { open: false, reason: PAUSED_BY_A_LIMIT, reopens_at: null } },
  })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastContext.Provider value={TOAST}>
        <Probe connection={connection} readOnlyReason={readOnlyReason} />
      </ToastContext.Provider>
    </QueryClientProvider>,
  )
    .replace(/^<output>|<\/output>$/g, '')
    .replaceAll('&#x27;', "'")
}

beforeEach(() => {
  // Noon in Toronto, the clock the link fixtures are set against
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-05T16:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('why Sync now is held back', () => {
  it("gives a read-only account's reason, before the link's own", () => {
    expect(blockFor(SPENT, REASON)).toBe(REASON)
    expect(blockFor(createConnection(), REASON)).toBe(REASON)
  })

  it("keeps the link's own reason, or none, on an account that takes writes", () => {
    expect(blockFor(SPENT, null)).toContain('has used its 20 SimpleFIN requests')
    expect(blockFor(createConnection())).toBe('open')
  })
})

describe('why Sync now is held back while a limit has paused it', () => {
  it("gives the limit's sentence before the link's own reason", () => {
    expect(blockForPausedByLimit(SPENT, null)).toBe(PAUSED_BY_A_LIMIT)
    expect(blockForPausedByLimit(createConnection(), null)).toBe(PAUSED_BY_A_LIMIT)
  })

  it("keeps a read-only account's reason first, since that account is never synced", () => {
    expect(blockForPausedByLimit(SPENT, REASON)).toBe(REASON)
  })

  it("keeps a user's read-only reason first, since it holds back every account", () => {
    expect(blockForPausedByLimit(SPENT, REASON, READ_ONLY_NOTICE)).toBe(READ_ONLY_REASON)
  })
})
