/**
 * Covers the switch on a linked credit card's balance caption that reads the bank's balance the other
 * way round: its label, whether it shows on or off as the link says, and what holds it back
 *
 * These tests catch the switch shown on when the link has it off or the reverse, no info icon beside
 * its label, and a switch that stays live while its change saves, with no busy mark, or for a user who
 * may only read their data with no reason given. Pressing it, the request it sends, the failure toast
 * and what the info icon says run in the browser
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))

const change = vi.hoisted(() => ({ isPending: false }))
vi.mock('@/api/bank-sync', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/bank-sync')>()),
  useSetBankReportsOwedAsPositive: () => ({ isPending: change.isPending, mutate: vi.fn() }),
}))

import { BalanceSign } from '@/pages/accounts/detail/components/bank-link/BalanceSign'
import { READ_ONLY_NOTICE, renderWithProfile } from '@tests/hooks/readOnlyFixtures'

/** Renders the switch for a card, with its change saving or not and a profile that may change data unless given a notice */
function renderSign(checked: boolean, { saving = false, readOnly = false } = {}): string {
  change.isPending = saving
  return renderWithProfile(<BalanceSign accountId="account-1" checked={checked} />, readOnly ? READ_ONLY_NOTICE : null)
}

/** The switch's own input, whose attributes say what a person is told */
function switchTag(markup: string): string {
  return markup.match(/<input[^>]*role="switch"[^>]*>/)?.[0] ?? ''
}

describe('the switch reading a card balance the other way round', () => {
  it('is named for what the user sees in the bank balance, with an icon that says when to turn it on', () => {
    const markup = renderSign(false)

    expect(markup).toContain('Owed shown as positive')
    expect(markup).toContain('aria-label="When to turn this on"')
    expect(markup).toMatch(/<label for="[^"]+"/)
  })

  it('keeps the info icon and its panel out of the labels, so they stay out of the switch name and its presses', () => {
    const labels = renderSign(false).match(/<label[^>]*>.*?<\/label>/g) ?? []

    expect(labels.length).toBeGreaterThan(0)
    for (const label of labels) {
      expect(label).not.toContain('When to turn this on')
      expect(label).not.toContain('Please turn this on')
    }
  })

  it.each([
    [false, false],
    [true, true],
  ])('shows a link set to %s as %s', (set, shownOn) => {
    expect(switchTag(renderSign(set)).includes('checked=""')).toBe(shownOn)
  })

  it('is live for a user who may change data, and not announced as busy', () => {
    const markup = renderSign(false)

    expect(switchTag(markup)).not.toMatch(/disabled|aria-disabled|aria-busy/)
  })

  it('holds still and is announced as busy while the change saves', () => {
    const tag = switchTag(renderSign(false, { saving: true }))

    expect(tag).toContain('disabled=""')
    expect(tag).toContain('aria-busy="true"')
  })

  it('is held back, with its reason described, for a user who may only read their data', () => {
    const tag = switchTag(renderSign(false, { readOnly: true }))

    expect(tag).toContain('aria-disabled="true"')
    expect(tag).toContain('aria-describedby=')
  })
})
