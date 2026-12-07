/**
 * Covers what the link flow's bank account step lists: each bank account with its balance under its
 * institution, the server's reason on one that can't be linked, the connection dropdown, how a relink
 * and a choice made again point back to the old bank account, and a listing that is still running or
 * found nothing
 *
 * These tests catch a bank account listed under another bank's name or the institution line left on
 * its card, an unavailable bank account hidden or offered as linkable or without its reason,
 * a balance written in a currency the provider made up, the dropdown shown for a single connection,
 * the choose-again callout missing, a notice shown above a relink's list, the like-before notes
 * missing or put on a bank account under another name, and a failed, running or empty listing shown as
 * an empty list. Choosing, switching connections and continuing run in the browser
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DiscoveredBankAccount } from '@/api/bank-sync'
import { BankAccountStep } from '@/components/bank-link-flow/BankAccountStep'
import type { LinkFlowMode, PreviousBankAccount } from '@/components/bank-link-flow/wording'
import { formatCurrency } from '@/utils/formatCurrency'
import { TEST_CURRENCIES, createBankAccount, createConnection } from './fixtures'

vi.mock('@/hooks/useMoneyFormatters', () => ({
  useMoneyFormatters: () => ({
    currencies: TEST_CURRENCIES,
    formatCurrency: (amount: number, currency: string) => formatCurrency(amount, currency, TEST_CURRENCIES),
  }),
}))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', tz: 'America/Toronto' }, accessToken: 'token' }),
}))

const PREVIOUS: PreviousBankAccount = {
  externalAccountId: 'ACT-1',
  name: 'Everyday Chequing',
  institution: 'Harbour Bank',
  providerName: 'SimpleFIN',
}

function renderStep({
  accounts = [createBankAccount()],
  connections = [createConnection()],
  mode = 'link',
  previous = null,
  listing = false,
  listingError = null,
  error,
}: {
  /** What a refused press found wrong with the choice */
  error?: string

  accounts?: DiscoveredBankAccount[]
  connections?: ReturnType<typeof createConnection>[]
  mode?: LinkFlowMode
  previous?: PreviousBankAccount | null

  /** Whether a fresh listing is still running */
  listing?: boolean

  /** Leaves the bank accounts unlisted, their read having failed with this */
  listingError?: Error | null
} = {}): string {
  return renderToStaticMarkup(
    <BankAccountStep
      mode={mode}
      previous={previous}
      connections={connections}
      connection={connections[0]}
      onConnectionChange={() => {}}
      discovered={listingError ? undefined : { discovery_pending: listing, accounts }}
      discoveredError={listingError}
      chosenId={null}
      onChoose={() => {}}
      error={error}
      disabled={false}
      onOpenSettings={() => {}}
    />,
  )
}

/** The markup of the one choice card naming this bank account */
function cardFor(markup: string, name: string): string {
  const cards = markup
    .split('role="radio"')
    .slice(1)
    .filter((card) => card.includes(`>${name}<`))
  expect(cards).toHaveLength(1)
  return cards[0]
}

describe('the bank account step', () => {
  it('lists each bank account with its balance, and none chosen', () => {
    const markup = renderStep()

    const card = cardFor(markup, 'Everyday Chequing')
    expect(card).toContain('$1,250.00')
    expect(markup).not.toContain('aria-checked="true"')
    expect(markup).toContain(
      'Missing a bank account? Please add the bank account in SimpleFIN Bridge, or add another connection in',
    )
  })

  it('lists the bank accounts under their institutions, named once in a header with a count and not on the cards', () => {
    const markup = renderStep({
      accounts: [
        createBankAccount({ external_id: 'ACT-1', name: 'TD Visa', institution_name: 'TD Canada Trust' }),
        createBankAccount({ external_id: 'ACT-2', name: 'Cobalt Card', institution_name: 'American Express' }),
        createBankAccount({ external_id: 'ACT-3', name: 'TD Savings', institution_name: 'TD Canada Trust' }),
      ],
    })

    const text = (value: string) => markup.indexOf(`>${value}<`)
    expect(text('American Express')).toBeGreaterThan(-1)
    expect(text('American Express')).toBeLessThan(text('Cobalt Card'))
    expect(text('Cobalt Card')).toBeLessThan(text('TD Canada Trust'))
    expect(text('TD Canada Trust')).toBeLessThan(text('TD Visa'))
    expect(text('TD Visa')).toBeLessThan(text('TD Savings'))
    expect(markup).toContain('>1 bank account<')
    expect(markup).toContain('>2 bank accounts<')
    expect(markup.split('TD Canada Trust')).toHaveLength(2)
    expect(cardFor(markup, 'TD Visa')).not.toContain('TD Canada Trust')
  })

  it('names each institution as the group of its bank accounts, headed by its own label', () => {
    const markup = renderStep({
      accounts: [
        createBankAccount({ external_id: 'ACT-1', name: 'Zed Card', institution_name: 'Zed Bank' }),
        createBankAccount({ external_id: 'ACT-2', name: 'Alpha Card', institution_name: 'Alpha Bank' }),
      ],
    })

    const at = (value: string) => markup.indexOf(value)
    const first = 'id="bank-link-institution-label-0"'
    const second = 'id="bank-link-institution-label-1"'
    expect(markup.match(/role="group" aria-labelledby="bank-link-institution-label-\d"/g)).toHaveLength(2)
    expect(at(first)).toBeGreaterThan(-1)
    expect(at(second)).toBeGreaterThan(-1)
    expect(at(first)).toBeLessThan(at('>Alpha Bank<'))
    expect(at('>Alpha Bank<')).toBeLessThan(at(second))
    expect(at(second)).toBeLessThan(at('>Zed Bank<'))
  })

  it('points the message to the first bank account shown that can be chosen, skipping one that cannot', () => {
    const markup = renderStep({
      accounts: [
        createBankAccount({ external_id: 'ACT-1', name: 'Zed Card', institution_name: 'Zed Bank' }),
        createBankAccount({
          external_id: 'ACT-2',
          name: 'Alpha Locked',
          institution_name: 'Alpha Bank',
          linkable: false,
        }),
        createBankAccount({ external_id: 'ACT-3', name: 'Alpha Card', institution_name: 'Alpha Bank' }),
      ],
    })

    const at = (value: string) => markup.indexOf(value)
    expect(at('id="bank-link-bank-account"')).toBeGreaterThan(at('>Alpha Locked<'))
    expect(at('id="bank-link-bank-account"')).toBeLessThan(at('>Alpha Card<'))
  })

  it('marks the list only once a press found no bank account chosen, pointing the first one that can be chosen to the message', () => {
    expect(renderStep()).not.toContain('role="alert"')
    expect(renderStep()).not.toContain('aria-invalid')

    const markup = renderStep({ error: 'Choose a bank account' })

    expect(markup).toMatch(/<p id="bank-link-bank-account-error" role="alert"[^>]*>Choose a bank account<\/p>/)
    expect(markup).toMatch(
      /role="radiogroup"[^>]*aria-invalid="true"[^>]*aria-describedby="bank-link-bank-account-error"/,
    )
    expect(markup).toMatch(/<button id="bank-link-bank-account"/)
  })

  it("lists a bank account that can't be linked as unavailable, with the server's reason", () => {
    const markup = renderStep({
      accounts: [
        createBankAccount({
          external_id: 'ACT-2',
          name: 'Travel Card',
          currency: 'USD',
          linkable: false,
          unavailable_reason: 'currency_mismatch',
          unavailable_message: 'In USD, but Everyday is in CAD',
        }),
        createBankAccount({
          external_id: 'ACT-3',
          name: 'Points',
          currency: 'https://example.com/points',
          balance: 900,
          linkable: false,
          unavailable_reason: 'custom_currency',
          unavailable_message: 'Uses a currency of its own, so no link is possible',
        }),
      ],
    })

    // Locked, not disabled, so the card stays reachable for its reason. The reason is no line on the
    // card, and reaches a screen reader as the card's description and everyone else in the tooltip
    const travel = cardFor(markup, 'Travel Card')
    expect(travel).toContain('aria-disabled="true"')
    expect(travel).not.toMatch(/ disabled=""/)
    expect(travel).not.toContain('var(--app-negative)')
    expect(travel).toContain('lucide-lock')
    expect(travel).toContain('opacity:0.55')
    expect(travel).toContain('In USD, but Everyday is in CAD')
    const points = cardFor(markup, 'Points')
    expect(points).toContain('aria-disabled="true"')
    expect(points).not.toContain('9.00')
    expect(points).toContain('Uses a currency of its own, so no link is possible')
  })

  it('leaves a bank account that can be linked as a plain card with a radio and no lock', () => {
    const card = cardFor(renderStep(), 'Everyday Chequing')

    expect(card).not.toContain('aria-disabled="true"')
    expect(card).not.toContain('lucide-lock')
    expect(card).not.toContain('opacity:0.55')
  })

  it('offers a choice of connection only when there is more than one', () => {
    expect(renderStep()).not.toContain('>Connection<')
    expect(
      renderStep({
        connections: [createConnection(), createConnection({ id: 'connection-2', nickname: 'Joint banks' })],
      }),
    ).toContain('>Connection<')
  })

  it('marks the same account as before and one under the same name, with no notice above the list', () => {
    const markup = renderStep({
      mode: 'relink',
      previous: PREVIOUS,
      accounts: [
        createBankAccount(),
        createBankAccount({ external_id: 'ACT-9' }),
        createBankAccount({ external_id: 'ACT-7', name: 'Rewards Visa' }),
      ],
    })

    expect(markup).not.toContain('Previously linked to')
    expect(markup).not.toContain('may now list the same bank account differently')
    expect(markup).toContain('>Same account as before<')
    expect(markup).toContain('>Same name as before<')
    expect(cardFor(markup, 'Rewards Visa')).not.toContain('as before')
  })

  it('names the bank account the provider now lists differently when choosing it again', () => {
    const markup = renderStep({
      mode: 'choose_again',
      previous: PREVIOUS,
      accounts: [createBankAccount({ external_id: 'ACT-9' })],
    })

    expect(markup).toContain('SimpleFIN now lists Everyday Chequing at Harbour Bank differently.')
    expect(markup).not.toContain('Previously linked to')
  })

  it('says the bank accounts are being listed while a first listing runs, rather than an empty list', () => {
    const markup = renderStep({ accounts: [], listing: true })

    expect(markup).toContain('role="status"')
    expect(markup).toContain('Listing the bank accounts…')
    expect(markup).not.toContain('role="radiogroup"')
  })

  it('says the provider returned none once a listing finds no bank accounts', () => {
    const markup = renderStep({ accounts: [] })

    expect(markup).toContain('SimpleFIN Bridge returned no bank accounts for this connection.')
    expect(markup).not.toContain('role="radiogroup"')
  })

  it('shows the failure when the bank accounts cannot load, rather than an empty list', () => {
    const markup = renderStep({ listingError: new Error('Failed to fetch') })

    expect(markup).toContain('role="alert"')
    expect(markup).toContain('Bank accounts could not load')
    expect(markup).not.toContain('role="radio"')
  })
})
