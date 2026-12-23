/**
 * Covers what the edit modal's Bank link section shows for each kind of account: a group account
 * kept manual, an account never linked, one linked before, an archived one, and a live link with
 * its facts, status, import and the notice for whatever holds its sync back
 *
 * These tests catch a group account offered a link, the previous link's bank account, provider or
 * date dropped from the relink text, the relink button worded as a first link, an archived account
 * or bank sync not being set up leaving the button live or its reason without the link to Settings, a failed read offering a link as if there were none,
 * a linked view missing a fact, its status or the running import, or offering review settings that
 * no longer exist, an import shown while a retry or a
 * stop holds it or dropped before it shows as done, a notice missing, worded unlike the issue, or shown for a link it doesn't apply to,
 * a notice's action losing focus to the link's own actions when the modal opens at the bank link,
 * the balance match offer missing from the balance panel's foot or shown with nothing offered,
 * a history or cut-off day reminder missing, worded wrongly for what came back, holding the offer back, or
 * taking the focus the modal gives the link's actions,
 * Sync now left live for something the server refuses or without the reason, a spent budget blamed
 * on the wrong request limit, a reason of two
 * sentences ending without the full stop the others of two have, held back by a bank
 * sign-in, left greyed once its requests free up, spinning while bank sync isn't set up, even for this
 * window's press, held back by the sync its own press started rather than reading Sync underway, or
 * dropping the focus it holds or the width it measures while the sync starts, and a read-only account
 * offered a link, a sync, a date range import or a balance match without its reason, and an account of a type
 * bank sync doesn't take offered a link or told to link. Opening the flow, the tooltip,
 * unlinking, pressing Sync now and dismissing a reminder run in the browser
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '@/api/accounts'
import type { AccountBankStatus, BankConnection, BankProvidersResponse } from '@/api/bank-sync'
import type { ActionStatus } from '@/api/action-status'
import { actionStatusKeys, bankSyncKeys, currencyKeys } from '@/api/cache/queryKeys'
import type { Currency } from '@/api/currency'
import {
  ACCOUNT_TYPE_LINK_INTRO,
  ACCOUNT_TYPE_LINK_REASON,
  BANK_CONNECTIONS_SETTINGS_PATH,
  BANK_SYNC_NOT_SET_UP_REASON,
  GROUP_ACCOUNT_LINK_REASON,
  SECURITY_SETTINGS_PATH,
  TWO_FACTOR_REQUIRED_REASON,
} from '@/components/bank-link-flow/constants'
import { AuthContext, type AuthContextValue } from '@/contexts/AuthContext'
import { ToastContext, type ToastValue } from '@/contexts/ToastContext'
import { BankLinkSection } from '@/pages/accounts/detail/components/bank-link/Section'
import { describeSyncNow } from '@/pages/accounts/detail/components/bank-link/syncNow'
import { PROVIDER_UNAVAILABLE_DETAIL } from '@/utils/bankSync'
import {
  createAccount,
  createConnection,
  createImport,
  createLink,
  createPreviousLink,
  createProviders,
  createStatus,
  createSync,
} from './fixtures'

// The section renders from what the cache holds, so a request sent while rendering fails the test
// rather than reaching the network
// The crossfade needs a browser to mount, so a button's content is drawn without its animated layers
vi.mock('@/components/loading/Crossfade', () => ({ Crossfade: ({ children }: { children: unknown }) => children }))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  authenticatedFetch: vi.fn(() => Promise.reject(new Error('The section sent a request while rendering'))),
}))

// Closed throughout, and their shell reads the open modals through a store that has no server
// snapshot, so a static render can't read them
vi.mock('@/components/bank-link-flow/Modal', () => ({ BankLinkFlowModal: () => null }))

// User-1, with its own personal account built by the fixtures
const AUTH: AuthContextValue = {
  user: {
    id: 'user-1',
    email: 'user-1@example.com',
    first_name: 'Ada',
    last_name: null,
    tz: 'America/Toronto',
    base_currency: 'CAD',
    date_format: 'month-day-year',
    import_rules_mode: 'automatic',
    import_rules_either_direction: true,
    bank_sync_time: '18:00:00',
    created_at: '2026-09-01T12:00:00Z',
    second_factor_reenrollment_required: false,
    deletion_due_at: null,
  },
  accessToken: 'token',
  loading: false,
  login: vi.fn(),
  verifyMfa: vi.fn(),
  signup: vi.fn(),
  confirmSignup: vi.fn(),
  setSession: vi.fn(),
  primeAccessToken: vi.fn(),
  setUser: vi.fn(),
  logout: vi.fn(),
}
const TOAST: ToastValue = { showToast: vi.fn(), dismissToast: vi.fn() }
const CURRENCIES: Currency[] = [{ id: 'CAD', name: 'Canadian Dollar', symbol: '$', minor_unit_exponent: 2 }]

// What the cache holds for the section to read, put there before each render
const read = {
  status: undefined as AccountBankStatus | undefined,
  statusError: null as Error | null,
  providers: undefined as BankProvidersResponse | undefined,
  connections: [] as BankConnection[],

  // What the server last said of Sync now, or nothing before it has answered
  syncNowStatus: undefined as ActionStatus | undefined,
}

// The notices name what each state stops or waits on
const RECONNECT_NOTICE =
  'SimpleFIN Bridge rejected the connection this account uses. Automatic sync is stopped for every account on it until you reconnect it in Settings.'
const CHOOSE_NOTICE =
  'SimpleFIN now lists Everyday Chequing differently. Please choose the bank account again to resume syncing.'
const SIGN_IN_NOTICE = 'Please sign in to your bank again in SimpleFIN Bridge.'
const ATTENTION_NOTICE = 'Reported by SimpleFIN: "Connection to Harbour Bank may need attention".'
const STOPPED_REASON = 'SimpleFIN refused the dates asked for. Use Sync now to try again'
const STOPPED_NOTICE = `${STOPPED_REASON}.`
const STOPPED_SYNC = createSync({
  state: 'sync_stopped',
  next_attempt_at: null,
  last_failure: { at: '2026-10-05T15:50:00Z', reason: STOPPED_REASON },
})
const PAUSED_NOTICE =
  'Sync is paused with 105 items waiting for review. Please review items until 50 or fewer are left to resume syncing.'
const WARNING_NOTICE = '85 new to review. Sync pauses at 100.'
const NOTICES = [
  RECONNECT_NOTICE,
  CHOOSE_NOTICE,
  SIGN_IN_NOTICE,
  ATTENTION_NOTICE,
  STOPPED_NOTICE,
  PAUSED_NOTICE,
  WARNING_NOTICE,
]

// Static rendering escapes apostrophes and quotation marks, so text is matched against the escaped form
function escaped(text: string): string {
  return text.replaceAll("'", '&#x27;').replaceAll('"', '&quot;')
}

// The paragraph a held-back button names as its description: the reason, then a link to where
// bank sync is set up
function expectNotSetUpNote(markup: string, button: string): void {
  const reasonId = button.match(/aria-describedby="([^"]+)"/)?.[1]
  const note = markup.split(`<p id="${reasonId}"`)[1]?.split('</p>')[0] ?? ''
  expect(note).toContain(escaped(BANK_SYNC_NOT_SET_UP_REASON))
  expect(note).toContain(`href="${BANK_CONNECTIONS_SETTINGS_PATH}"`)
  expect(note).toContain('Open bank connections')
}

// The same paragraph while the account needs two-factor sign-in, with a link to Security instead. It
// comes before bank sync not being set up, since the user can fix it
function expectTwoFactorNote(markup: string, button: string): void {
  const reasonId = button.match(/aria-describedby="([^"]+)"/)?.[1]
  const note = markup.split(`<p id="${reasonId}"`)[1]?.split('</p>')[0] ?? ''
  expect(note).toContain(TWO_FACTOR_REQUIRED_REASON)
  expect(note).toContain(`href="${SECURITY_SETTINGS_PATH}"`)
  expect(note).toContain('Set up two-factor sign-in')
  expect(note).not.toContain('Open bank connections')
}

// Writes a date as the reminders do, with non-breaking spaces, so a phone never wraps it between its
// month and its day
function unbroken(date: string): string {
  return date.replaceAll(' ', ' ')
}

/**
 * Renders the section in the app's providers over a cache holding what `read` says. A failed read
 * stays failed on render, as it does once the app's own retries have run out. Static rendering marks
 * where one text node meets the next. Text is matched without them
 */
function renderSection(account: Account = createAccount(), autoFocus = false): string {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false, retryOnMount: false } },
  })
  client.setQueryData(currencyKeys.list(), CURRENCIES)
  client.setQueryData(bankSyncKeys.providers(), read.providers)
  client.setQueryData(bankSyncKeys.connections(), read.connections)
  client.setQueryData(bankSyncKeys.accountStatus(account.id), read.status)
  if (read.syncNowStatus) {
    client.setQueryData(actionStatusKeys.action('sync_now'), { actions: { sync_now: read.syncNowStatus } })
  }
  if (read.statusError) {
    client
      .getQueryCache()
      .build(client, { queryKey: bankSyncKeys.accountStatus(account.id) })
      .setState({
        status: 'error',
        error: read.statusError,
        errorUpdateCount: 1,
      })
  }

  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={AUTH}>
        <ToastContext.Provider value={TOAST}>
          <MemoryRouter>
            <BankLinkSection account={account} sectionNumber="03" autoFocus={autoFocus} />
          </MemoryRouter>
        </ToastContext.Provider>
      </AuthContext.Provider>
    </QueryClientProvider>,
  ).replaceAll('<!-- -->', '')
}

function getButton(markup: string, label: string): string {
  return markup.match(new RegExp(`<button(?:(?!</button>).)*${label}</button>`, 's'))?.[0] ?? ''
}

// Sync now's label sits inside its feedback wrapper, beside the copy it measures its width by, and
// gives way to a spinner or a tick. Those are labelled instead
function getSyncNowButton(markup: string): string {
  return (
    markup.match(
      /<button(?:(?!<\/button>).)*(?:Sync now|aria-label="Starting sync"|aria-label="Sync underway")(?:(?!<\/button>).)*<\/button>/s,
    )?.[0] ?? ''
  )
}

// Synced an hour ago and due again in three hours. That is what Sync now normally meets
function linkSynced(sync = createSync()): AccountBankStatus {
  return createStatus({
    link: createLink({ state: sync.state === 'choose_account' ? 'choose_account' : 'active', sync }),
  })
}

beforeEach(() => {
  // Noon in Toronto, the clock the link fixtures are set against
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-05T16:00:00Z'))
  read.status = createStatus()
  read.statusError = null
  read.providers = createProviders()
  read.connections = [createConnection()]
  read.syncNowStatus = undefined
})

afterEach(() => {
  vi.useRealTimers()
})

describe('BankLinkSection', () => {
  it('keeps a group account manual, with no way to link it', () => {
    read.status = undefined
    const markup = renderSection(createAccount({ group_id: 'group-1' }))
    expect(markup).toContain(`${escaped(GROUP_ACCOUNT_LINK_REASON)} Its transactions stay manual.`)
    expect(markup).not.toContain('Link bank account')
  })

  it('offers a first link to an account never linked', () => {
    const markup = renderSection()
    expect(markup).toContain('Bank link')
    expect(markup).toContain(
      'Link a bank account to bring in transactions automatically. Each one waits for your review before reaching a balance.',
    )
    expect(getButton(markup, 'Link bank account')).not.toContain('aria-disabled')
  })

  it('names the previous link and offers to reconnect it', () => {
    read.status = createStatus({ previous_link: createPreviousLink() })
    const markup = renderSection()
    expect(markup).toContain(
      'Previously linked to Everyday Chequing at Harbour Bank through SimpleFIN, until Sep 20, 2026. Reconnecting brings in what the bank reported since.',
    )
    expect(getButton(markup, 'Reconnect bank account')).not.toBe('')
    expect(markup).not.toContain('Link bank account')
  })

  it("keeps the previous link's text, with Reconnect held back, on an account of a type bank sync doesn't take", () => {
    read.status = createStatus({ previous_link: createPreviousLink() })
    const markup = renderSection(createAccount({ account_kind: 'amortizing', account_type: 'mortgage' }))
    const button = getButton(markup, 'Reconnect bank account')
    const reasonId = button.match(/aria-describedby="([^"]+)"/)?.[1]

    expect(markup).toContain('Previously linked to Everyday Chequing at Harbour Bank through SimpleFIN')
    expect(markup).not.toContain(escaped(ACCOUNT_TYPE_LINK_INTRO))
    expect(button).toContain('aria-disabled="true"')
    expect(markup).toMatch(new RegExp(`id="${reasonId}"[^>]*hidden=""[^>]*>${escaped(ACCOUNT_TYPE_LINK_REASON)}<`))
  })

  it("refuses a link on an archived account, and while bank sync isn't set up, saying why under the button", () => {
    // Both reasons last, so each sits under the button as the button's description
    const archived = renderSection(createAccount({ is_archived: true }))
    const archivedButton = getButton(archived, 'Link bank account')
    expect(archivedButton).toContain('aria-disabled="true"')
    const reasonId = archivedButton.match(/aria-describedby="([^"]+)"/)?.[1]
    expect(archived).toContain(
      `<p id="${reasonId}" class="text-sm" style="color:var(--app-text-muted)">Archived accounts are read-only</p>`,
    )

    read.providers = createProviders({ sync_running: false })
    const paused = renderSection()
    const pausedButton = getButton(paused, 'Link bank account')
    expect(pausedButton).toContain('aria-disabled="true"')
    expectNotSetUpNote(paused, pausedButton)
    expect(archived).not.toContain('Open bank connections')
  })

  it("refuses a link on an account of a type bank sync doesn't take, saying why in the button's tooltip only", () => {
    read.providers = createProviders({ sync_running: false })
    const markup = renderSection(createAccount({ account_kind: 'amortizing', account_type: 'mortgage' }))
    const button = getButton(markup, 'Link bank account')
    const reasonId = button.match(/aria-describedby="([^"]+)"/)?.[1]

    expect(button).toContain('aria-disabled="true"')
    // The button's own hidden description reads the reason, and nothing prints it or the paused note beside it
    expect(markup).toMatch(new RegExp(`id="${reasonId}"[^>]*hidden=""[^>]*>${escaped(ACCOUNT_TYPE_LINK_REASON)}<`))
    expect(markup).not.toContain(`<p id="${reasonId}"`)
    expect(markup).not.toContain('Open bank connections')
    // The paragraph states the limit in place of inviting a link its button refuses
    expect(markup).toContain(escaped(ACCOUNT_TYPE_LINK_INTRO))
    expect(markup).not.toContain('Link a bank account to bring in transactions automatically')
  })

  it('gives the reason for a type bank sync does not take before the two-factor hold, and the hold for an allowed type', () => {
    read.providers = createProviders({ two_factor_required: true })
    const held = renderSection(createAccount({ account_kind: 'amortizing', account_type: 'mortgage' }))
    const heldButton = getButton(held, 'Link bank account')
    const heldId = heldButton.match(/aria-describedby="([^"]+)"/)?.[1]
    expect(held).toMatch(new RegExp(`id="${heldId}"[^>]*hidden=""[^>]*>${escaped(ACCOUNT_TYPE_LINK_REASON)}<`))
    expect(held).not.toContain(TWO_FACTOR_REQUIRED_REASON)
    expect(held).not.toContain('Set up two-factor sign-in')

    const allowed = renderSection(createAccount())
    const allowedButton = getButton(allowed, 'Link bank account')
    expect(allowedButton).toContain('aria-disabled="true"')
    expectTwoFactorNote(allowed, allowedButton)
    expect(allowed).not.toContain(escaped(ACCOUNT_TYPE_LINK_INTRO))
  })

  it('marks its control for the modal to focus only when the modal opens at the bank link', () => {
    const atBankLink = renderSection(createAccount(), true)
    expect(getButton(atBankLink, 'Link bank account')).toContain('data-modal-initial-focus="true"')
    expect(getButton(renderSection(), 'Link bank account')).not.toContain('data-modal-initial-focus')
  })

  it('shows a live link with its facts, its status, the running import and a way to unlink, with no review settings', () => {
    read.status = createStatus({
      link: createLink({ import: createImport(), sync: createSync({ state: 'importing', last_success_at: null }) }),
    })
    const markup = renderSection()
    for (const fact of [
      'Bank account',
      'Everyday Chequing',
      'Institution',
      'Harbour Bank',
      'Through',
      'SimpleFIN',
      'History from',
      'Jun 1, 2026',
    ]) {
      expect(markup).toContain(fact)
    }
    expect(markup).toContain('Status')
    expect(markup).toContain('Importing · 1 of 2</span>')
    expect(markup).toContain('Importing from Jun 1, 2026')
    expect(markup).toContain('12 found · 1 of 2')
    expect(markup).toMatch(/role="progressbar"[^>]*aria-valuemax="2"[^>]*aria-valuenow="1"/)
    expect(getButton(markup, 'Unlink')).not.toBe('')
    expect(markup).not.toContain('Review settings')
    expect(markup).not.toContain('Link bank account')
  })

  it('offers the balance match at the foot of the balance panel only while there is one, with the status still synced', () => {
    const balance = {
      amount: 125000,
      available: null,
      available_unreadable: false,
      balance_date: '2026-10-03T22:00:00Z',
      ledger_balance: 100000,
      difference: -25000,
    }
    const link = createLink({ sync: createSync({ state: 'synced' }) })
    read.status = createStatus({
      link,
      balance,
      balance_match: { amount: 25000, waiting_amount: 0, adjustment_date: '2026-05-31' },
    })
    const markup = renderSection(createAccount({ current_balance: 100000 }))

    expect(markup).toMatch(/As of .*Match SimpleFIN&#x27;s balance.*Adds a balance adjustment on May 31, 2026/s)
    expect(markup).not.toContain('Opening balance to confirm')

    // Matched, with no difference left
    read.status = createStatus({
      link,
      balance: { ...balance, ledger_balance: 125000, difference: 0 },
      balance_match: null,
    })
    expect(renderSection()).not.toContain('Adds a balance adjustment')
  })

  it.each([
    [
      'less history than it asked for',
      { requested_start: '2026-06-01', earliest_returned: '2026-06-09' },
      'Less history than your chosen start',
      `SimpleFIN returned transactions from ${unbroken('Jun 9, 2026')}, not ${unbroken('Jun 1, 2026')}. The bank probably keeps no more history.`,
    ],
    [
      'no history at all',
      { requested_start: '2026-06-01', earliest_returned: null },
      'No history returned yet',
      `SimpleFIN hasn't returned any posted transactions from ${unbroken('Jun 1, 2026')} yet. If you used this account since then, please check for missing transactions.`,
    ],
  ])(
    "reminds of an import or catch-up that returned %s, never blaming the bank's history limit when nothing came back, with a ✕ to dismiss it",
    (_, reminder, title, body) => {
      read.status = createStatus({ link: createLink({ history_reminder: reminder }) })
      const markup = renderSection()
      expect(markup).toContain(`>${title}</p>`)
      expect(markup).toContain(`>${escaped(body)}</p>`)
      expect(markup.match(/aria-label="Dismiss"/g)).toHaveLength(1)
      expect(markup).not.toContain('You may be missing some transactions')
    },
  )

  it('reminds of a day that brought back as many transactions as the provider sends at once, with a ✕ to dismiss it', () => {
    read.status = createStatus({ link: createLink({ cut_off_day: '2026-10-03' }) })
    const markup = renderSection()
    expect(markup).toContain('>You may be missing some transactions</p>')
    expect(markup).toContain(
      `>SimpleFIN sent its maximum number of transactions for ${unbroken('Oct 3, 2026')}, so that day may have more transactions. Please check that day&#x27;s transactions.</p>`,
    )
    expect(markup.match(/aria-label="Dismiss"/g)).toHaveLength(1)
    expect(markup).not.toContain('history the bank keeps')
  })

  it('shows both reminders ahead of the balances, with the balance match offer still at their foot', () => {
    read.status = createStatus({
      link: createLink({
        history_reminder: { requested_start: '2026-06-01', earliest_returned: null },
        cut_off_day: '2026-10-03',
      }),
      balance: {
        amount: 125000,
        available: null,
        available_unreadable: false,
        balance_date: '2026-10-03T22:00:00Z',
        ledger_balance: 100000,
        difference: -25000,
      },
      balance_match: { amount: 25000, waiting_amount: 0, adjustment_date: '2026-05-31' },
    })
    const markup = renderSection(createAccount({ current_balance: 100000 }))
    const order = [
      'No history returned yet',
      'You may be missing some transactions',
      'As of ',
      'Adds a balance adjustment',
    ].map((text) => markup.indexOf(text))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('shows the failure when the link cannot load, rather than offering a link', () => {
    read.status = undefined
    read.statusError = new Error('Failed to fetch')
    const markup = renderSection()
    expect(markup).toContain('role="alert"')
    expect(markup).toContain('Bank link could not load')
    expect(markup).not.toContain('Link bank account')
  })

  it('leaves the import and every notice out of a synced link', () => {
    read.status = createStatus({ link: createLink() })
    const markup = renderSection()
    expect(markup).toContain('Synced 1 hour ago</span>')
    expect(markup).not.toContain('role="progressbar"')
    for (const notice of NOTICES) expect(markup).not.toContain(escaped(notice))
    expect(markup).not.toContain('aria-label="Dismiss"')
  })

  it.each([
    [
      'a rejected connection, with a way to Settings',
      createSync({ state: 'reconnect_needed' }),
      RECONNECT_NOTICE,
      'Open settings',
    ],
    [
      'a bank account to choose again, with a way to choose it',
      createSync({ state: 'choose_account' }),
      CHOOSE_NOTICE,
      'Choose bank account',
    ],
    ['a bank asking for its sign-in again', createSync({ state: 'bank_signin_needed' }), SIGN_IN_NOTICE, null],
    [
      "a bank needing the user, in the provider's own words",
      createSync({
        state: 'bank_signin_needed',
        signin_needed_message: 'Reported by SimpleFIN: "Connection to Harbour Bank may need attention"',
      }),
      ATTENTION_NOTICE,
      null,
    ],
    ['a sync the provider refused the dates of, with its reason', STOPPED_SYNC, STOPPED_NOTICE, null],
    [
      'a sync paused for review',
      createSync({ state: 'paused', paused: true, waiting_new_count: 105 }),
      PAUSED_NOTICE,
      null,
    ],
    [
      'a review backlog nearing the pause',
      createSync({ state: 'review_warning', review_warning: true, waiting_new_count: 85 }),
      WARNING_NOTICE,
      null,
    ],
  ])('shows one notice for %s', (_, sync, notice, action) => {
    read.status = createStatus({
      link: createLink({ state: sync.state === 'choose_account' ? 'choose_account' : 'active', sync }),
    })
    const markup = renderSection()
    for (const other of NOTICES) expect(markup.includes(escaped(other))).toBe(other === notice)
    if (action) expect(getButton(markup, action)).toContain('data-bank-link-action="true"')
  })

  it("adds no second full stop to a stopped sync's notice where the provider's quoted words end in one", () => {
    const reason = 'Reported by SimpleFIN: "Please ask for fewer days."'
    read.status = createStatus({
      link: createLink({
        sync: createSync({
          state: 'sync_stopped',
          next_attempt_at: null,
          last_failure: { at: '2026-10-05T15:50:00Z', reason },
        }),
      }),
    })
    expect(renderSection()).toContain(`>${escaped(reason)}</`)
  })

  it('says a provider removed from the server stops the link, in place of the notice its state would show', () => {
    read.status = createStatus({
      link: createLink({ provider_available: false, sync: createSync({ state: 'reconnect_needed' }) }),
    })
    const markup = renderSection()
    expect(markup).toContain(escaped(PROVIDER_UNAVAILABLE_DETAIL))
    expect(markup).toContain('Provider unavailable')
    for (const notice of NOTICES) expect(markup).not.toContain(escaped(notice))
  })

  it('shows the import while it waits on the request budget, as while it runs', () => {
    read.status = createStatus({
      link: createLink({
        import: createImport({ state: 'waiting_on_budget' }),
        sync: createSync({ state: 'import_waiting_on_budget' }),
      }),
    })
    expect(renderSection()).toContain('role="progressbar"')
  })

  it('holds a finished import as done once the status has moved on to synced', () => {
    read.status = createStatus({
      link: createLink({ import: createImport({ state: 'complete', windows_done: 2 }), sync: createSync() }),
    })
    const markup = renderSection()
    expect(markup).toContain('role="progressbar"')
    expect(markup).toContain('Imported from Jun 1, 2026')
  })

  // The import keeps its progress for when it goes on, but saying it is importing would contradict the status
  it.each([
    [
      'a retry',
      createSync({
        state: 'retrying',
        last_failure: { at: '2026-10-05T15:50:00Z', reason: "SimpleFIN Bridge couldn't be reached" },
      }),
    ],
    ['a rejected connection', createSync({ state: 'reconnect_needed', next_attempt_at: null })],
    ['a bank asking for its sign-in again', createSync({ state: 'bank_signin_needed' })],
    ['a refused sync', STOPPED_SYNC],
  ])('leaves out an import that %s holds', (_, sync) => {
    read.status = createStatus({ link: createLink({ import: createImport({ state: 'waiting' }), sync }) })
    const markup = renderSection()
    expect(markup).not.toContain('role="progressbar"')
    expect(markup).not.toContain('Importing from Jun 1, 2026')
  })

  it('keeps the review notices through a sync, since they follow the backlog rather than the state', () => {
    read.status = createStatus({
      link: createLink({ sync: createSync({ state: 'syncing', review_warning: true, waiting_new_count: 85 }) }),
    })
    expect(renderSection()).toContain(WARNING_NOTICE)
  })

  it.each([
    [
      "a notice's action ahead of the link's own actions, passing over Sync now while the notice holds it",
      createStatus({ link: createLink({ state: 'choose_account', sync: createSync({ state: 'choose_account' }) }) }),
      ['Choose bank account', 'Unlink'],
    ],
    [
      'Sync now, then Import a date range, ahead of Unlink while a sync can run',
      linkSynced(),
      ['Sync now', 'Import a date range', 'Unlink'],
    ],
    [
      'Sync now ahead of Unlink while the import waits to start, which a press starts at once',
      createStatus({
        link: createLink({
          import: createImport(),
          sync: createSync({ state: 'importing', last_success_at: null, import_starts_at: '2026-10-05T16:02:00Z' }),
        }),
      }),
      ['Sync now', 'Unlink'],
    ],
    [
      'Unlink first while the import holds Sync now, since focus would open the reason over the section',
      createStatus({
        link: createLink({ import: createImport(), sync: createSync({ state: 'importing', last_success_at: null }) }),
      }),
      ['Unlink'],
    ],
  ])('marks for the modal to focus %s', (_, status, expected) => {
    read.status = status
    const markup = renderSection(createAccount(), true)
    const marked = [
      ...markup.matchAll(
        /<button[^>]*data-modal-initial-focus="true"[^>]*>(?:(?!<\/button>).)*?([A-Z][a-z]+(?: [a-z]+)*)(?:<\/span>)*<\/button>/gs,
      ),
    ]
    expect(marked.map((match) => match[1])).toEqual(expected)
  })

  it.each([
    [
      // A worker fetching the import's next part runs a sync too. The import's own reason outranks the sync's
      'an import runs',
      createStatus({
        link: createLink({
          import: createImport(),
          sync: createSync({ state: 'importing', last_success_at: null, sync_running: true }),
        }),
      }),
      'The import is still in progress',
    ],
    ['a sync runs', linkSynced(createSync({ state: 'syncing', sync_running: true })), 'A sync is already in progress'],
    [
      'a sync runs under a bank sign-in that shows over it, since a second sync would spend another request',
      linkSynced(createSync({ state: 'bank_signin_needed', sync_running: true })),
      'A sync is already in progress',
    ],
    [
      'the connection needs reconnecting',
      linkSynced(createSync({ state: 'reconnect_needed' })),
      'Please reconnect SimpleFIN in Settings first',
    ],
    [
      'the bank account has to be chosen again',
      linkSynced(createSync({ state: 'choose_account' })),
      'Please choose the bank account again first',
    ],
    [
      'the review pause holds the sync',
      linkSynced(createSync({ state: 'paused', paused: true, waiting_new_count: 105 })),
      'Paused until 50 or fewer items wait for review',
    ],
  ])('disables Sync now while %s, saying why', (_, status, reason) => {
    read.status = status
    const markup = renderSection()
    expect(getSyncNowButton(markup)).toContain('aria-disabled="true"')
    expect(markup).toContain(escaped(reason))
  })

  it("leaves Sync now to its own refusals while the deployment's pause of automatic sync shows", () => {
    read.status = linkSynced(createSync({ state: 'sync_paused' }))
    const markup = renderSection()
    expect(getSyncNowButton(markup)).not.toContain('aria-disabled')
    expect(markup).toContain('Sync paused')
  })

  it("greys out Sync now with the server's own sentence while a limit has paused it, ahead of every other reason", () => {
    read.status = linkSynced(createSync({ state: 'paused', paused: true, waiting_new_count: 105 }))
    read.syncNowStatus = { open: false, reason: 'Sync now is paused for this account', reopens_at: null }
    const markup = renderSection()
    const button = getSyncNowButton(markup)

    expect(button).toContain('aria-disabled="true"')
    expect(button).not.toContain('disabled=""')
    expect(markup).toContain('Sync now is paused for this account')
  })

  it('shows no limit, count or date while Sync now is open, though the server has answered', () => {
    read.status = linkSynced()
    read.syncNowStatus = { open: true, reason: null, reopens_at: null }
    const markup = renderSection()

    expect(getSyncNowButton(markup)).not.toContain('aria-disabled')
    expect(markup).not.toContain('Sync now is paused')
  })

  it('disables Sync now while the connection has spent its requests, saying when more are available', () => {
    read.status = linkSynced()
    read.connections = [
      createConnection({
        request_budget: { limit: 20, used: 20, available_again_at: '2026-10-05T19:00:00Z', held_by_provider: false },
      }),
    ]
    const markup = renderSection()
    expect(getSyncNowButton(markup)).toContain('aria-disabled="true"')
    expect(markup).toContain(
      escaped(
        'This connection has used its 20 SimpleFIN requests in the last 24 hours. More are available in 3 hours.',
      ),
    )
  })

  it("disables Sync now while SimpleFIN's own limit holds the connection's requests, saying so", () => {
    read.status = linkSynced()
    read.connections = [
      createConnection({
        request_budget: { limit: 20, used: 20, available_again_at: '2026-10-05T19:00:00Z', held_by_provider: true },
      }),
    ]
    const markup = renderSection()
    expect(getSyncNowButton(markup)).toContain('aria-disabled="true"')
    expect(markup).toContain(
      escaped('SimpleFIN says this connection has reached its request limit. More are available in 3 hours.'),
    )
  })

  it('offers Sync now again once the spent requests free up, though the connection still reads as spent', () => {
    read.status = linkSynced()
    read.connections = [
      createConnection({
        request_budget: { limit: 20, used: 20, available_again_at: '2026-10-05T16:05:00Z', held_by_provider: false },
      }),
    ]
    expect(renderSection()).toContain(
      escaped(
        'This connection has used its 20 SimpleFIN requests in the last 24 hours. More are available in 5 minutes.',
      ),
    )

    vi.setSystemTime(new Date('2026-10-05T16:05:00Z'))
    const markup = renderSection()

    expect(getSyncNowButton(markup)).not.toContain('aria-disabled')
    expect(markup).not.toContain('More are available')
  })

  it.each([
    ['nothing asked for', createSync()],
    [
      'a sync asked for in any window that nothing starts until the worker is back',
      createSync({ sync_requested: true }),
    ],
  ])("disables Sync now while bank sync isn't set up, with %s, saying why under the actions", (_, sync) => {
    read.status = linkSynced(sync)
    read.providers = createProviders({ sync_running: false })
    const markup = renderSection()
    expect(getSyncNowButton(markup)).toContain('aria-disabled="true"')
    expect(getSyncNowButton(markup)).not.toContain('aria-label="Starting sync"')
    expectNotSetUpNote(markup, getSyncNowButton(markup))
  })

  it('disables Sync now and Link bank account while the account needs two-factor sign-in, linking under each to Security', () => {
    read.status = linkSynced(createSync())
    read.providers = createProviders({ two_factor_required: true, sync_running: false })
    const linked = renderSection()
    const syncNow = getSyncNowButton(linked)
    expect(syncNow).toContain('aria-disabled="true"')
    expectTwoFactorNote(linked, syncNow)

    read.status = createStatus()
    const unlinked = renderSection()
    const linkButton = getButton(unlinked, 'Link bank account')
    expect(linkButton).toContain('aria-disabled="true"')
    expectTwoFactorNote(unlinked, linkButton)
  })

  it('prints no reason under the actions while another reason holds Sync now back first', () => {
    read.status = linkSynced(createSync({ state: 'syncing', sync_running: true }))
    read.providers = createProviders({ sync_running: false })
    expect(renderSection()).not.toContain('Open bank connections')
  })

  it.each([
    ['a synced link', createSync()],
    [
      'a bank asking for its sign-in again, so the user can check straight after signing in',
      createSync({ state: 'bank_signin_needed' }),
    ],
  ])('offers Sync now on %s', (_, sync) => {
    read.status = linkSynced(sync)
    const button = getSyncNowButton(renderSection())
    expect(button).toContain('Sync now')
    expect(button).not.toContain('aria-disabled')
  })

  it('reads as the sync starting until a worker starts a sync asked for in any window, keeping focus and the width of its label', () => {
    read.status = linkSynced(createSync({ sync_requested: true }))
    const button = getSyncNowButton(renderSection())
    expect(button).toContain('aria-label="Starting sync"')
    expect(button).toContain('aria-busy="true"')
    expect(button).not.toMatch(/ (aria-)?disabled/)

    // The hidden label the width is measured from, kept for a button the modal opens while the sync starts
    expect(button).toMatch(/<span[^>]* aria-hidden="true"[^>]*>(?:(?!<\/button>).)*Sync now/s)
  })

  it('offers Import a date range on a synced link, live', () => {
    read.status = linkSynced()
    const button = getButton(renderSection(), 'Import a date range')
    expect(button).not.toBe('')
    expect(button).not.toContain('aria-disabled')
  })

  it.each([
    [
      'a date range import running',
      createLink({
        sync: createSync({ state: 'importing' }),
        import: createImport(),
        range_import: {
          first_day: '2026-03-01',
          last_day: '2026-05-31',
          next_day: '2026-03-01',
          restores_dismissed: false,
        },
      }),
    ],
    ['the import still running', createLink({ sync: createSync({ state: 'importing' }), import: createImport() })],
    [
      'the import waiting for the other accounts',
      createLink({
        import: createImport(),
        sync: createSync({ state: 'importing', import_starts_at: '2026-10-05T16:02:00Z' }),
      }),
    ],
    ['the review pause', createLink({ sync: createSync({ state: 'paused', paused: true, waiting_new_count: 120 }) })],
  ])('holds Import a date range back with its reason for %s', (_, link) => {
    read.status = createStatus({ link })
    expect(getButton(renderSection(), 'Import a date range')).toContain('aria-disabled="true"')
  })

  it('names the date range in the running import and its status', () => {
    read.status = createStatus({
      link: createLink({
        sync: createSync({ state: 'importing' }),
        import: createImport({ requested_start: '2026-03-01' }),
        range_import: {
          first_day: '2026-03-01',
          last_day: '2026-05-31',
          next_day: '2026-04-01',
          restores_dismissed: true,
        },
      }),
    })
    const markup = renderSection()
    expect(markup).toContain('Importing Mar 1 – May 31, 2026')
    expect(markup).not.toContain('Importing from Mar 1, 2026')
  })

  it('says why the last date range import stopped or left days out', () => {
    read.status = linkSynced()
    read.status.link!.range_outcome =
      "Transactions before Oct 1, 2025 weren't imported: SimpleFIN reaches back 12 months"
    expect(renderSection()).toContain(
      escaped("Transactions before Oct 1, 2025 weren't imported: SimpleFIN reaches back 12 months."),
    )
  })
})

// What this window's own press shows lives in the button's state. A static render can't drive it
describe('describeSyncNow', () => {
  it("reads Sync underway once the worker has started this window's sync, rather than as held back by it", () => {
    const link = createLink({ sync: createSync({ state: 'syncing', sync_running: true }) })
    expect(describeSyncNow('success', link, createConnection(), createProviders())).toEqual({
      status: 'success',
      block: null,
    })
  })

  it('holds Sync now back while the provider is gone from the server, saying why', () => {
    const link = createLink({ provider_available: false })
    expect(describeSyncNow('idle', link, createConnection(), createProviders())).toEqual({
      status: 'idle',
      block: PROVIDER_UNAVAILABLE_DETAIL,
    })
  })

  it("stops reading as starting this window's sync once bank sync isn't set up, saying why instead", () => {
    const link = createLink({ sync: createSync({ sync_requested: true }) })
    const providers = createProviders({ sync_running: false })
    expect(describeSyncNow('loading', link, createConnection(), providers)).toEqual({
      status: 'idle',
      block: BANK_SYNC_NOT_SET_UP_REASON,
    })
  })
})

describe('the import start reminder', () => {
  const REMINDER = 'Syncing starts shortly. Please link your other accounts now to import them together.'

  const waiting = () =>
    createStatus({
      link: createLink({
        import: createImport({ windows_done: 0, items_found: 0 }),
        sync: createSync({ state: 'importing', last_success_at: null, import_starts_at: '2026-10-05T16:02:00Z' }),
      }),
    })

  it('shows the reminder as plain text while the import waits for more links', () => {
    read.status = waiting()
    const markup = renderSection()
    expect(markup).toContain(escaped(REMINDER))
    expect(markup).not.toContain('Start now')
  })

  it('says the import starts soon and hides its progress while it waits', () => {
    read.status = waiting()
    const markup = renderSection()
    expect(markup).toContain('Starts soon')
    expect(markup).not.toContain('Importing')
    expect(markup).not.toContain('role="progressbar"')
    expect(markup).not.toContain('0 found')
  })

  it('holds Sync now back while the import waits, once the account needs two-factor sign-in, linking under it to Security', () => {
    read.status = waiting()
    read.providers = createProviders({ two_factor_required: true })
    const markup = renderSection()
    const syncNow = getSyncNowButton(markup)
    expect(syncNow).toContain('aria-disabled="true"')
    expectTwoFactorNote(markup, syncNow)
  })

  it('offers Sync now while the import waits, though the connection has spent its requests', () => {
    read.status = waiting()
    read.connections = [
      createConnection({
        request_budget: { limit: 20, used: 20, available_again_at: '2026-10-05T19:00:00Z', held_by_provider: false },
      }),
    ]
    const markup = renderSection()
    expect(getSyncNowButton(markup)).not.toContain('aria-disabled')
    expect(markup).not.toContain('More are available')
  })

  it('holds Sync now back as the import is running once it has started, and shows no reminder', () => {
    read.status = createStatus({
      link: createLink({
        import: createImport(),
        sync: createSync({ state: 'importing', last_success_at: null, import_starts_at: null }),
      }),
    })
    const markup = renderSection()
    expect(markup).not.toContain(escaped(REMINDER))
    expect(getSyncNowButton(markup)).toContain('aria-disabled="true"')
    expect(markup).toContain('The import is still in progress')
  })
})

// Nothing a sync brings in reaches an account the server keeps read-only, so the section marks it once with a
// "Read-only" pill and holds back every action that would write to the account. Unlinking stays open
describe('the bank link of a read-only account', () => {
  const REASON = 'Records in USD are read-only. They can be archived or deleted'
  const readOnly = () => createAccount({ currency: 'USD', read_only_reason: REASON })

  it("refuses a first link, with the reason in the button's tooltip rather than lasting text", () => {
    const markup = renderSection(readOnly())
    const button = getButton(markup, 'Link bank account')
    const reasonId = button.match(/aria-describedby="([^"]+)"/)?.[1]

    expect(button).toContain('aria-disabled="true"')
    // The button's own hidden description reads the reason, and nothing prints it under the button
    expect(markup).toMatch(new RegExp(`id="${reasonId}"[^>]*hidden=""[^>]*>${REASON}<`))
    expect(markup).not.toContain(`<p id="${reasonId}"`)
    expect(markup).not.toContain('Open bank connections')
  })

  it('marks the link read-only in a pill, and holds back Sync now and Import a date range with its reason', () => {
    read.status = linkSynced()
    const markup = renderSection(readOnly())
    const reasonId = markup.match(/<span id="([^"]+)" data-testid="read-only-reason-pill" tabindex="0"/)?.[1]
    const range = getButton(markup, 'Import a date range')

    expect(reasonId).toBeDefined()
    // The pill holds the reason for a screen reader, and no lasting sentence shows
    expect(markup).toContain(`<span class="sr-only">. ${REASON}</span>`)
    expect(markup).not.toContain(`<span id="${reasonId}">${REASON}</span>`)
    expect(getSyncNowButton(markup)).toContain('aria-disabled="true"')
    expect(range).toContain('aria-disabled="true"')
    expect(range).toContain(`aria-describedby="${reasonId}"`)
    expect(getButton(markup, 'Unlink')).not.toBe('')
    expect(getButton(markup, 'Unlink')).not.toContain('aria-disabled')
  })

  it('offers no balance match, since matching records an adjustment', () => {
    read.status = createStatus({
      link: createLink({ sync: createSync({ state: 'synced' }) }),
      balance: {
        amount: 125000,
        available: null,
        available_unreadable: false,
        balance_date: '2026-10-03T22:00:00Z',
        ledger_balance: 100000,
        difference: -25000,
      },
      balance_match: { amount: 25000, waiting_amount: 0, adjustment_date: '2026-05-31' },
    })

    expect(renderSection(readOnly())).not.toContain('Adds a balance adjustment')
  })

  it('holds nothing back on an account that takes writes', () => {
    read.status = linkSynced()
    const markup = renderSection(createAccount({ read_only_reason: null }))

    expect(getSyncNowButton(markup)).not.toContain('aria-disabled')
    expect(markup).not.toContain(REASON)
  })
})

// A card's bank may send what is owed as positive, the opposite of the ledger, so a switch on the balances' caption line reads it the other way round
describe('the switch reading a credit card balance the other way round', () => {
  const SWITCH_LABEL = 'Owed shown as positive'
  const BALANCE = {
    amount: -32000,
    available: null,
    available_unreadable: false,
    balance_date: '2026-10-03T22:00:00Z',
    ledger_balance: -30000,
    difference: 2000,
  }

  it.each([
    ['shows the switch for a credit card with a balance', 'revolving', 'credit_card', BALANCE, true],
    ['leaves the switch out for a checking account with a balance', 'asset', 'checking', BALANCE, false],
    ['leaves the switch out for a line of credit with a balance', 'revolving', 'line_of_credit', BALANCE, false],
    ['leaves the switch out for a credit card with no balance yet', 'revolving', 'credit_card', null, false],
    [
      'leaves the switch out for a credit card whose balance cannot be read',
      'revolving',
      'credit_card',
      { ...BALANCE, amount: null },
      false,
    ],
  ] as const)('%s', (_, accountKind, accountType, balance, shown) => {
    read.status = createStatus({ link: createLink({ sync: createSync({ state: 'synced' }) }), balance })

    const markup = renderSection(createAccount({ account_kind: accountKind, account_type: accountType }))

    expect(markup.includes(SWITCH_LABEL)).toBe(shown)
  })

  it.each([
    [false, false],
    [true, true],
  ])('shows a link set to %s as %s', (set, shownOn) => {
    read.status = createStatus({
      link: createLink({ sync: createSync({ state: 'synced' }), bank_reports_owed_as_positive: set }),
      balance: BALANCE,
    })

    const tag = renderSection(createAccount({ account_kind: 'revolving', account_type: 'credit_card' })).match(
      /<input[^>]*role="switch"[^>]*>/,
    )?.[0]

    expect(tag?.includes('checked=""')).toBe(shownOn)
  })
})
