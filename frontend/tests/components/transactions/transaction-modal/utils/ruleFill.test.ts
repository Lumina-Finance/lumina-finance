/**
 * Covers what a bank item's import rules fill into the review form and the lines beneath the fields
 *
 * These tests catch a rule's category turning the bank's amount around, a line naming the wrong rule or
 * staying after the person changed its field, a category or tags the rules couldn't fill leaving the
 * person with an empty field and no reason, and a reason that says something untrue for its direction
 */
import { describe, expect, it } from 'vitest'
import type { BankReviewGivenCategory, BankReviewGivenValue, BankReviewRuleFill } from '@/api/bank-sync'
import { buildReviewItemForm } from '@/components/transactions/transaction-modal/utils/initialForm'
import { buildAddReviewItemPayload } from '@/components/transactions/transaction-modal/utils/payloads'
import { applyRuleFill, getRuleFillLines } from '@/components/transactions/transaction-modal/utils/ruleFill'
import type { TransactionFormValues } from '@/components/transactions/transaction-modal/types'
import { currencies } from './fixtures'

const PAY = { id: 'rule-pay', name: 'Pay' }
const COFFEE = { id: 'rule-coffee', name: 'Coffee' }

const given = (id: string, name: string, rule = PAY): BankReviewGivenValue => ({ id, name, rule, auto_matched: false })
const category = (kind: BankReviewGivenCategory['kind'], rule = PAY) => ({
  ...given('salary', 'Salary', rule),
  kind,
  rule,
})

/** A fill giving a merchant, an income category and two tags, the tags from two rules */
const FILL: BankReviewRuleFill = {
  merchant: given('acme', 'Acme'),
  category: category('income'),
  tags: [given('work', 'Work'), given('daily', 'Daily', COFFEE)],
  category_left_out: null,
  tags_left_out: null,
}
const EMPTY_FILL: BankReviewRuleFill = {
  merchant: null,
  category: null,
  tags: [],
  category_left_out: null,
  tags_left_out: null,
}

function reviewForm(amount: number, fill: BankReviewRuleFill | null): TransactionFormValues {
  return buildReviewItemForm(
    {
      account_id: 'everyday',
      bank: {
        date: '2026-09-21',
        amount,
        raw_amount: null,
        description: 'DIRECT DEP ACME',
        note: null,
        merchant: null,
      },
      rule_fill: fill,
    },
    'CAD',
    currencies,
  )
}

describe('the form a bank item opens with, filled in by its rules', () => {
  it('sets the merchant, the category and the tags, and leaves the bank amount and its direction as they were', () => {
    expect(reviewForm(200000, FILL)).toMatchObject({
      kind: 'income',
      direction: 'credit',
      amount: '2000.00',
      merchant_id: 'acme',
      category_id: 'salary',
      tag_ids: ['work', 'daily'],
    })
    expect(
      reviewForm(-4200, { ...EMPTY_FILL, category: category('expense'), merchant: given('acme', 'Acme') }),
    ).toMatchObject({ kind: 'expense', direction: 'debit', amount: '42.00', category_id: 'salary' })
  })

  it.each([
    ['a refund under an expense category stays money in', 'expense', 4200, 'credit'],
    ['money taken back under an income category stays money out', 'income', -4200, 'debit'],
  ] as const)('%s, and is sent with the bank amount', (_case, kind, amount, direction) => {
    const form = reviewForm(amount, { ...EMPTY_FILL, category: category(kind), merchant: given('acme', 'Acme') })

    expect(form).toMatchObject({ kind, direction, amount: '42.00', category_id: 'salary' })
    expect(buildAddReviewItemPayload(form, 2)).toMatchObject({ amount, category_id: 'salary' })
  })

  it('leaves what the rules did not give empty, and a form with no fill as it always was', () => {
    expect(reviewForm(-4200, { ...EMPTY_FILL, merchant: given('acme', 'Acme') })).toMatchObject({
      merchant_id: 'acme',
      category_id: '',
      tag_ids: [],
    })
    expect(reviewForm(-4200, null)).toMatchObject({ merchant_id: '', category_id: '', tag_ids: [] })
    expect(applyRuleFill(reviewForm(-4200, null), null)).toEqual(reviewForm(-4200, null))
  })
})

describe('the lines beneath the filled fields', () => {
  const filled = reviewForm(200000, FILL)

  it('name the rule behind each filled field, the tags naming each rule once', () => {
    expect(getRuleFillLines(FILL, filled)).toEqual({
      merchant: { tone: 'filled', text: 'Filled in by Pay' },
      category: { tone: 'filled', text: 'Filled in by Pay' },
      tags: { tone: 'filled', text: 'Filled in by Pay and Coffee' },
    })
    expect(
      getRuleFillLines({ ...FILL, tags: [given('work', 'Work'), given('daily', 'Daily')] }, filled).tags?.text,
    ).toBe('Filled in by Pay')
  })

  it('show nothing for an item no rule filled', () => {
    expect(getRuleFillLines(null, filled)).toEqual({ merchant: null, category: null, tags: null })
    expect(getRuleFillLines(EMPTY_FILL, filled)).toEqual({ merchant: null, category: null, tags: null })
  })

  it('go away from the field the person changes, and only that field', () => {
    expect(getRuleFillLines(FILL, { ...filled, merchant_id: 'other' })).toMatchObject({
      merchant: null,
      category: { text: 'Filled in by Pay' },
      tags: { text: 'Filled in by Pay and Coffee' },
    })
    expect(getRuleFillLines(FILL, { ...filled, category_id: 'other' })).toMatchObject({
      category: null,
      merchant: { text: 'Filled in by Pay' },
    })
    expect(getRuleFillLines(FILL, { ...filled, tag_ids: ['work'] }).tags).toBeNull()
    expect(getRuleFillLines(FILL, { ...filled, tag_ids: ['work', 'daily', 'mine'] }).tags).not.toBeNull()
  })
})

describe('the lines for a category or tags the rules could not fill', () => {
  const form = reviewForm(-4200, null)

  it.each([
    [
      'income_for_money_out',
      'income',
      'The rule "Pay" didn\'t fill in the category "Salary": it\'s an income category, this item is money out, and "Set categories in either direction" wasn\'t on.',
    ],
    [
      'expense_for_money_in',
      'expense',
      'The rule "Pay" didn\'t fill in the category "Salary": it\'s an expense category, this item is money in, and "Set categories in either direction" wasn\'t on.',
    ],
    [
      'transfer',
      'transfer',
      'The rule "Pay" didn\'t fill in the category "Salary": a rule can\'t fill in a transfer category.',
    ],
    [
      'no_direction',
      'income',
      'The rule "Pay" didn\'t fill in the category "Salary": the amount doesn\'t say if this is money in or money out.',
    ],
  ] as const)('say why a %s category was left out, naming the rule', (reason, kind, text) => {
    const fill = { ...EMPTY_FILL, category_left_out: { ...category(kind), reason } }

    expect(getRuleFillLines(fill, form).category).toEqual({ tone: 'left-out', text })
  })

  it('stop once the person has chosen a category themselves', () => {
    const fill = {
      ...EMPTY_FILL,
      category_left_out: { ...category('income'), reason: 'income_for_money_out' as const },
    }

    expect(getRuleFillLines(fill, { ...form, category_id: 'groceries' }).category).toBeNull()
  })

  it('say why no tag was filled in, naming each rule behind them', () => {
    const one = { ...EMPTY_FILL, tags_left_out: { rules: [PAY], count: 40, limit: 32, reason: 'too_many' as const } }
    const two = { ...one, tags_left_out: { ...one.tags_left_out, rules: [PAY, COFFEE] } }

    expect(getRuleFillLines(one, form).tags).toEqual({
      tone: 'left-out',
      text: 'The rule "Pay" didn\'t fill in any tags: it adds 40 tags and a transaction holds at most 32.',
    })
    expect(getRuleFillLines(two, form).tags?.text).toBe(
      'The rules "Pay" and "Coffee" didn\'t fill in any tags: they add 40 tags together and a transaction holds at most 32.',
    )
    expect(getRuleFillLines(one, { ...form, tag_ids: ['mine'] }).tags).toBeNull()
  })
})

describe('the values an imported file gave a waiting row', () => {
  const FILE_FILL: BankReviewRuleFill = {
    merchant: { id: 'acme', name: 'Acme', rule: null, auto_matched: false },
    category: { id: 'salary', name: 'Salary', kind: 'income', rule: null, auto_matched: false },
    tags: [{ id: 'work', name: 'Work', rule: null, auto_matched: false }],
    category_left_out: null,
    tags_left_out: null,
  }

  it('are filled into the form and carry no line saying a rule filled them in', () => {
    const filled = reviewForm(200000, FILE_FILL)

    expect(filled).toMatchObject({ merchant_id: 'acme', category_id: 'salary', tag_ids: ['work'] })
    expect(getRuleFillLines(FILE_FILL, filled)).toEqual({ merchant: null, category: null, tags: null })
  })

  it('name only the rules behind the tags a rule added beside the file tags', () => {
    const fill = { ...FILE_FILL, tags: [...FILE_FILL.tags, given('daily', 'Daily', COFFEE)] }

    expect(getRuleFillLines(fill, reviewForm(200000, fill)).tags?.text).toBe('Filled in by Coffee')
  })

  it('open with the file note and its transfer counterparty, not the file text as the note', () => {
    const form = buildReviewItemForm(
      {
        account_id: 'everyday',
        source: 'file',
        counterparty_account_id: 'savings',
        counterparty_account_scope: 'tracked',
        bank: {
          date: '2026-09-21',
          amount: -5000,
          raw_amount: null,
          description: 'HARBOUR COFFEE',
          note: 'morning',
          merchant: null,
        },
        rule_fill: null,
      },
      'CAD',
      currencies,
    )

    expect(form).toMatchObject({ notes: 'morning', counterparty_account_id: 'savings' })
  })

  it.each([
    { amount: -5000, counterparty_account_id: 'savings', counterparty_account_scope: 'tracked' as const },
    { amount: 5000, counterparty_account_id: 'savings', counterparty_account_scope: 'tracked' as const },
    { amount: -5000, counterparty_account_id: null, counterparty_account_scope: 'outside' as const },
  ])('open a transfer row as a transfer and send the other side its file gave: %o', ({ amount, ...otherSide }) => {
    const form = buildReviewItemForm(
      {
        account_id: 'everyday',
        source: 'file',
        ...otherSide,
        bank: { date: '2026-09-21', amount, raw_amount: null, description: 'TRANSFER', note: null, merchant: null },
        rule_fill: {
          ...FILE_FILL,
          category: { id: 'transfer', name: 'Transfer', kind: 'transfer', rule: null, auto_matched: false },
        },
      },
      'CAD',
      currencies,
    )

    expect(form.kind).toBe('transfer')
    // The server refuses a transfer category sent without its counterparty
    expect(buildAddReviewItemPayload(form, 2)).toMatchObject({ amount, ...otherSide })
  })
})

describe('the values matched from past transactions', () => {
  const MATCHED_FILL: BankReviewRuleFill = {
    merchant: { id: 'acme', name: 'Acme', rule: null, auto_matched: true },
    category: { id: 'salary', name: 'Salary', kind: 'income', rule: null, auto_matched: true },
    tags: [{ id: 'work', name: 'Work', rule: null, auto_matched: true }],
    category_left_out: null,
    tags_left_out: null,
  }
  const MATCHED = { tone: 'filled', text: 'Matched from your past transactions' }

  it('are filled into the form, each with a line saying where it came from until the person changes that field', () => {
    const form = reviewForm(200000, MATCHED_FILL)

    expect(form).toMatchObject({ merchant_id: 'acme', category_id: 'salary', tag_ids: ['work'] })
    expect(getRuleFillLines(MATCHED_FILL, form)).toEqual({ merchant: MATCHED, category: MATCHED, tags: MATCHED })
    expect(getRuleFillLines(MATCHED_FILL, { ...form, merchant_id: 'other' }).merchant).toBeNull()
    expect(getRuleFillLines(MATCHED_FILL, { ...form, tag_ids: [] }).tags).toBeNull()
  })
})
