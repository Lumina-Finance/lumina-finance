/**
 * Guards what the account page calls an account's figure. Money held is a balance, and a house or a car has
 * a value. These tests catch the chart card, its tooltip or the delete panel going back to "balance" for a
 * property or vehicle account, and "value" reaching an account that holds money
 */
import { renderWithProfile } from '@tests/hooks/readOnlyFixtures'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountType } from '@/api/accounts/types'
import { createAccount } from '@tests/pages/accounts/detail/components/bank-link/fixtures'

const chart = vi.hoisted(() => ({ figure: undefined as string | undefined }))
vi.mock('@/pages/accounts/detail/components/balance-chart/Chart', () => ({
  BalanceChart: ({ figure }: { figure: string }) => {
    chart.figure = figure
    return null
  },
}))
vi.mock('@/api/accounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/accounts')>()),
  useAccountSnapshots: () => ({ data: [], isPending: false, isFetching: false, isError: false }),
}))
// The loading label is drawn too, so its wording is checked beside the rest
vi.mock('@/hooks/useLoadingSnapshot', () => ({
  useLoadingSnapshot: ({ snapshot }: { snapshot: unknown }) => ({
    displaySnapshot: snapshot,
    contentConcealed: false,
    loadingVisible: true,
    shouldReduceMotion: true,
  }),
}))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', tz: 'America/Toronto', base_currency: 'CAD' }, accessToken: 'token' }),
}))
vi.mock('@/hooks/useMoneyFormatters', () => ({
  useMoneyFormatters: () => ({
    formatCurrency: (amount: number) => `${amount}`,
    formatMovedCurrency: (amount: number) => `${amount}`,
    currencies: [],
  }),
}))

import BalanceChartCard from '@/pages/accounts/detail/components/balance-chart/Card'
import { BalanceChartTooltipContent } from '@/pages/accounts/detail/components/balance-chart/TooltipContent'
import { DeleteAccountPanel } from '@/pages/accounts/detail/components/edit-identity/sections/DeletePanel'
import type { BalanceChartDataPoint } from '@/pages/accounts/detail/utils/balanceChartViewModel'

/** Markup without the comments React leaves between a word and the text around it */
function render(node: Parameters<typeof renderWithProfile>[0]): string {
  return renderWithProfile(node).replaceAll('<!-- -->', '')
}

function renderDeletePanel(accountType: AccountType): string {
  return render(
    <DeleteAccountPanel
      account={createAccount({ account_type: accountType })}
      deleteStage="confirm"
      deleteNameInput=""
      deleteError={null}
      deleteLoading={false}
      isBusy={false}
      isLinkLoading={false}
      archiveReason={null}
      onArchiveInstead={() => {}}
      onContinue={() => {}}
      onDelete={() => {}}
      onNameChange={() => {}}
    />,
  )
}

const CASES = [
  { accountType: 'property', figure: 'value', label: 'Value' },
  { accountType: 'vehicle', figure: 'value', label: 'Value' },
  { accountType: 'checking', figure: 'balance', label: 'Balance' },
] as const

beforeEach(() => {
  chart.figure = undefined
})

describe.each(CASES)('the figure of a $accountType account', ({ accountType, figure, label }) => {
  const other = figure === 'value' ? /balance/i : /value/i

  it(`is a ${figure} throughout the chart card`, () => {
    const markup = render(<BalanceChartCard account={createAccount({ account_type: accountType })} />)
    // Class names and attributes holding a setting aren't words anyone reads
    const words = markup.replace(/ (?:class|value)="[^"]*"/g, '')

    expect(words).toContain(`Current ${figure}`)
    expect(words).toContain(`>${label}<`)
    expect(words).toContain(`aria-label="${label} chart view"`)
    expect(words).toContain(`aria-label="${label} range"`)
    expect(words).toContain(`Loading current ${figure}`)
    expect(words).not.toMatch(other)
    expect(chart.figure).toBe(figure)
  })

  it(`is a ${figure} in the chart's tooltip`, () => {
    const point = { tooltipLabel: 'Dec 1, 2026', balance: 100, periodBalance: 0 } as BalanceChartDataPoint
    const markup = render(
      <BalanceChartTooltipContent point={point} chartMode="balance" figure={figure} currency="CAD" />,
    )

    expect(markup).toContain(label)
  })

  it(`is a ${figure} in what deleting the account removes`, () => {
    expect(renderDeletePanel(accountType)).toContain(`${figure} history`)
  })
})
