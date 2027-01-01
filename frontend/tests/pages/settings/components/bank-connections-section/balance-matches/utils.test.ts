/**
 * Covers the rules behind matching the balances of every account on a connection at once
 *
 * These tests catch the waiting transactions left out of the balance shown after approval, a card's
 * positive balance matched before the user says what it is, or matched the wrong way round once they
 * do, and an account that can't be matched yet being sent or holding back the rest
 */
import { describe, expect, it } from 'vitest'
import type { ConnectionBalanceMatch } from '@/api/bank-sync'
import {
  buildBalanceMatchRows,
  buildMatchesPayload,
  describeMatchHold,
  findSignProblems,
  signField,
} from '@/pages/settings/components/bank-connections-section/balance-matches/utils'

function match(overrides: Partial<ConnectionBalanceMatch> = {}): ConnectionBalanceMatch {
  return {
    account_id: 'account-1',
    bank_balance: 100_000,
    balance_date: '2026-06-10',
    ledger_balance: 0,
    waiting_amount: -20_000,
    amount: 120_000,
    adjustment_date: '2026-05-31',
    blocked_reason: null,
    owed_sign_unanswered: false,
    ...overrides,
  }
}

// A card the bank shows as +$500 with nothing in the app yet and $50 of purchases waiting
const card = match({
  account_id: 'card-1',
  bank_balance: 50_000,
  waiting_amount: -5_000,
  amount: 55_000,
  owed_sign_unanswered: true,
})

describe('the balance match list', () => {
  it('counts what is waiting into the balance once approved', () => {
    const [row] = buildBalanceMatchRows([match({ ledger_balance: 3_000, amount: 117_000 })], {})
    expect(row).toMatchObject({ ledgerBalance: 3_000, approvedBalance: -17_000, amount: 117_000 })
  })

  it('shows no adjustment for a positive card until its balance is explained, and marks it on a press', () => {
    const rows = buildBalanceMatchRows([card], {})
    expect(rows[0].amount).toBeNull()
    expect(findSignProblems(rows)[signField('card-1')]).toBe('Choose owed or credit')
  })

  it('turns the bank balance around for what is owed, and keeps the offer for a credit', () => {
    const [owed] = buildBalanceMatchRows([card], { 'card-1': 'owed' })
    expect(owed).toMatchObject({ bankBalance: -50_000, amount: -45_000 })

    const [credit] = buildBalanceMatchRows([card], { 'card-1': 'credit' })
    expect(credit).toMatchObject({ bankBalance: 50_000, amount: 55_000 })
  })

  it('sends each amount shown with the answer for a card, leaving out the blocked accounts', () => {
    const blocked = match({
      account_id: 'account-2',
      amount: null,
      waiting_amount: null,
      blocked_reason: 'unreadable_amount',
    })
    const rows = buildBalanceMatchRows([match(), blocked, card], { 'card-1': 'owed' })

    expect(rows[1].blockedNote).toContain('waiting transactions')
    expect(buildMatchesPayload(rows)).toEqual([
      { account_id: 'account-1', offered_amount: 120_000 },
      { account_id: 'card-1', offered_amount: -45_000, bank_reports_owed_as_positive: true },
    ])
  })

  it('still sends a card whose answer alone closes the difference', () => {
    const rows = buildBalanceMatchRows([{ ...card, ledger_balance: -45_000 }], { 'card-1': 'owed' })
    expect(buildMatchesPayload(rows)).toEqual([
      { account_id: 'card-1', offered_amount: 0, bank_reports_owed_as_positive: true },
    ])
  })
})

describe('describeMatchHold', () => {
  it('holds the button only while nothing could be matched', () => {
    const importing = match({ blocked_reason: 'importing' })
    expect(describeMatchHold(0, undefined)).toBe('No bank account is linked yet.')
    expect(describeMatchHold(2, [])).toBe('Every balance matches the bank.')
    expect(describeMatchHold(2, [importing])).toContain('once importing finishes')
    expect(describeMatchHold(2, [importing, match()])).toBeNull()
    expect(describeMatchHold(2, undefined)).toBeNull()
  })
})
