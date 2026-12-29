/**
 * Covers how the review block words and scopes waiting bank items: what each kind's row shows in a
 * ledger row's category and merchant places, the amount it shows, its date, the backlog notice, the
 * accounts whose items it reads, and the order new items are reviewed in
 *
 * These tests catch a correction naming its changed fields in another order than "amount and date",
 * or saying nothing when it names none the block knows, a new item with an amount its currency can't
 * hold losing decimal places, a bank amount that isn't a number vanishing,
 * a removal showing the bank's amount rather than the ledger's, a date in this year carrying its year,
 * a warning shown over a pause, accounts named out of the order given, a scoped list
 * asking for a group or shared account's items (the server refuses it), Keep window open
 * going on to a correction, skipping a new item, or ending while a new item before it still waits, a
 * row missing the merchant or category a rule gave it or showing one a rule left out, and the
 * wrong reason on Reapply updated rules while it is unavailable. They also catch Accept staying open on
 * a bank change to a split transaction's amount (the server refuses it) or held when the parts already
 * add up to the bank's amount
 */
import { describe, expect, it } from 'vitest'
import type { BankReviewBacklog, BankReviewItem, BankReviewItemKind } from '@/api/bank-sync/types'
import type { Currency } from '@/api/currency'
import {
  describeBacklogNotice,
  describeReviewRow,
  findNextNewItem,
  formatBankAmount,
  formatReviewDate,
  getReviewAccountIds,
  getReviewItemAmount,
  getApproveAllReason,
  getApproveSelectedReason,
  getSplitAmountReason,
  SPLIT_AMOUNT_REASON,
  type TickedReviewItem,
} from '@/components/transactions/utils/bankReview'
import { formatMovedCurrency } from '@/utils/formatCurrency'

const MINUS = String.fromCodePoint(0x2212)
const CURRENCIES: Currency[] = [{ id: 'USD', name: 'US Dollar', symbol: '$', minor_unit_exponent: 2 }]
const formatMoved = (amount: number, currency: string) => formatMovedCurrency(amount, currency, CURRENCIES)

/** Builds an item of the given kind on Everyday, for $12.50 out on Sep 21, 2026 */
function createReviewItem(kind: BankReviewItemKind, overrides: Partial<BankReviewItem> = {}): BankReviewItem {
  const bank = {
    date: '2026-09-21',
    amount: -1250,
    raw_amount: null,
    description: 'COUNTDOWN 123',
    note: 'COUNTDOWN 123',
    merchant: null,
  }
  return {
    id: `item-${kind}`,
    kind,
    account_id: 'everyday',
    provider: 'simplefin',
    provider_name: 'SimpleFIN',
    source: 'bank',
    counterparty_account_id: null,
    counterparty_account_scope: null,
    received_at: '2026-09-22T12:00:00Z',
    version: 1,
    bank,
    transaction_id: kind === 'new' ? null : 'transaction-1',
    current: kind === 'new' ? null : { ...bank, amount: -1800 },
    changed_fields: [],
    protected_fields: [],
    rule_fill: null,
    ...overrides,
  }
}

function createBacklog(
  accountId: string,
  waiting: number,
  state: { paused?: boolean; warned?: boolean } = {},
): BankReviewBacklog {
  return {
    account_id: accountId,
    waiting_new_count: waiting,
    paused: state.paused ?? false,
    review_warning: state.warned ?? false,
  }
}

const EVERYDAY = { id: 'everyday', name: 'Everyday', owner_id: 'user-1', group_id: null }
const SAVINGS = { id: 'savings', name: 'Savings', owner_id: 'user-1', group_id: null }
const JOINT = { id: 'joint', name: 'Joint', owner_id: null, group_id: 'group-1' }
const SHARED = { id: 'shared', name: 'Shared', owner_id: 'user-2', group_id: null }

describe("what a correction or removal shows in the category's place", () => {
  it.each([
    ['a removal', createReviewItem('removal'), 'The bank no longer reports this transaction'],
    [
      'a correction to the amount',
      createReviewItem('correction', { changed_fields: ['amount'] }),
      'The bank changed the amount',
    ],
    [
      'a correction to the date and amount',
      createReviewItem('correction', { changed_fields: ['date', 'amount'] }),
      'The bank changed the amount and date',
    ],
    [
      'a correction to every field',
      createReviewItem('correction', { changed_fields: ['description', 'date', 'amount'] }),
      'The bank changed the amount, date and bank description',
    ],
    [
      'a correction naming no field it knows',
      createReviewItem('correction', { changed_fields: [] }),
      'The bank changed this transaction',
    ],
  ])('says what %s is about, over the bank description', (_, item, heading) => {
    expect(describeReviewRow(item)).toEqual({ heading, name: 'COUNTDOWN 123', categoryId: null })
  })
})

describe('what a new item shows, as a ledger row shows a transaction', () => {
  const rule = { id: 'rule-1', name: 'Pay' }
  const merchant = { id: 'merchant-1', name: 'Acme', rule, auto_matched: false }
  const category = { id: 'category-1', name: 'Salary', kind: 'income' as const, rule, auto_matched: false }
  const fill = (overrides: Partial<NonNullable<BankReviewItem['rule_fill']>>) => ({
    merchant: null,
    category: null,
    tags: [],
    category_left_out: null,
    tags_left_out: null,
    ...overrides,
  })

  it.each([
    [
      'a merchant and a category',
      fill({ merchant, category }),
      { heading: 'Salary', name: 'Acme', categoryId: 'category-1' },
    ],
    ['a merchant alone', fill({ merchant }), { heading: 'Uncategorized', name: 'Acme', categoryId: null }],
    ['a category alone', fill({ category }), { heading: 'Salary', name: 'COUNTDOWN 123', categoryId: 'category-1' }],
    [
      'tags alone',
      fill({ tags: [{ id: 'tag-1', name: 'Work', rule, auto_matched: false }] }),
      { heading: 'Uncategorized', name: 'COUNTDOWN 123', categoryId: null },
    ],
  ])(
    'shows what the rules gave when they give %s, and the bank description for a missing merchant',
    (_, ruleFill, row) => {
      expect(describeReviewRow(createReviewItem('new', { rule_fill: ruleFill }))).toEqual(row)
    },
  )

  it('shows an item no rule matched as Uncategorized with its bank description', () => {
    expect(describeReviewRow(createReviewItem('new'))).toEqual({
      heading: 'Uncategorized',
      name: 'COUNTDOWN 123',
      categoryId: null,
    })
  })

  it("leaves out a category the rules gave that doesn't fit the item", () => {
    const item = createReviewItem('new', {
      rule_fill: fill({ merchant, category_left_out: { ...category, reason: 'income_for_money_out' } }),
    })

    expect(describeReviewRow(item)).toEqual({ heading: 'Uncategorized', name: 'Acme', categoryId: null })
  })
})

describe('why Approve all is unavailable', () => {
  it.each([
    [
      { any_addable: false, changed: false, read_only_reason: null },
      'No waiting item is ready to add: each needs a merchant and a category',
    ],
    [
      { any_addable: false, changed: true, read_only_reason: null },
      'No waiting item is ready to add: each needs a merchant and a category',
    ],
    [{ any_addable: true, changed: false, read_only_reason: null }, null],
    [{ any_addable: true, changed: true, read_only_reason: null }, null],
  ])('gives the one reason, whatever the rules changed, for %j', (rules, reason) => {
    expect(getApproveAllReason(rules)).toBe(reason)
  })

  it("gives the server's sentence when the only items ready sit in read-only accounts", () => {
    const reason = 'Your plan keeps accounts in other currencies read-only.'

    expect(getApproveAllReason({ any_addable: false, read_only_reason: reason })).toBe(reason)
  })
})

describe('why Approve selected is unavailable', () => {
  const rule = { id: 'rule-1', name: 'Cafes' }
  const fill = {
    merchant: { id: 'm', name: 'Corner Cafe', rule, auto_matched: false },
    category: { id: 'c', name: 'Coffee shops', kind: 'expense' as const, rule, auto_matched: false },
    tags: [],
    category_left_out: null,
    tags_left_out: null,
  }
  const tick = (overrides: Partial<TickedReviewItem>): TickedReviewItem => ({
    ...createReviewItem('new', { rule_fill: fill }),
    hasChanged: false,
    isArchived: false,
    ...overrides,
  })
  const ready = tick({})
  const uncategorized = tick({ rule_fill: { ...fill, category: null } })
  const merchantless = tick({ rule_fill: { ...fill, merchant: null } })
  const tooManyTags = tick({
    rule_fill: { ...fill, tags_left_out: { rules: [rule], count: 33, limit: 32, reason: 'too_many' } },
  })
  const unpriced = tick({ bank: { ...ready.bank, amount: null, raw_amount: '-1.234' } })
  const changed = tick({ hasChanged: true })
  const archived = tick({ isArchived: true })

  it('gives no reason while one ticked item is ready, whatever the others lack', () => {
    expect(getApproveSelectedReason([uncategorized, unpriced, changed, archived, ready])).toBeNull()
  })

  it('names the merchant and category when every ticked item lacks one', () => {
    for (const item of [uncategorized, merchantless]) {
      expect(getApproveSelectedReason([item])).toBe(
        'No ticked item is ready to add: each needs a merchant and a category',
      )
    }
  })

  it('asks for a changed item to be ticked again only when that makes it ready', () => {
    expect(getApproveSelectedReason([uncategorized, changed])).toBe(
      '1 ticked item changed after you ticked it. Please untick it, then tick it again to add it',
    )
    expect(getApproveSelectedReason([changed, changed])).toBe(
      '2 ticked items changed after you ticked them. Please untick them, then tick them again to add them',
    )
    expect(getApproveSelectedReason([{ ...uncategorized, hasChanged: true }])).toBe(
      'No ticked item is ready to add: each needs a merchant and a category',
    )
  })

  it('says when every ticked item sits in an archived account', () => {
    expect(getApproveSelectedReason([archived])).toBe('Nothing you ticked can be added while its account is archived')
  })

  it('sends the user to the items when they are held back for different or less common reasons', () => {
    for (const item of [tooManyTags, unpriced, archived]) {
      expect(getApproveSelectedReason([uncategorized, item])).toBe(
        "No ticked item is ready to add. Please open each item to see what's wrong",
      )
    }
  })
})

describe('the amount an item shows', () => {
  it('shows the ledger amount a removal would take out, struck through', () => {
    expect(getReviewItemAmount(createReviewItem('removal'), 'USD', formatMoved)).toEqual({
      text: `${MINUS}$18.00`,
      sign: -1,
      isStruckThrough: true,
    })
  })

  it('shows the bank amount of a new item, with money in signed for the positive colour', () => {
    const refund = createReviewItem('new', { bank: { ...createReviewItem('new').bank, amount: 4250 } })

    expect(getReviewItemAmount(refund, 'USD', formatMoved)).toEqual({
      text: '+$42.50',
      sign: 1,
      isStruckThrough: false,
    })
  })

  it('shows every decimal place the bank sent when the currency holds fewer', () => {
    const exact = createReviewItem('new', {
      bank: { ...createReviewItem('new').bank, amount: null, raw_amount: '-1234.567' },
    })

    expect(getReviewItemAmount(exact, 'USD', formatMoved)).toEqual({
      text: `${MINUS}$1,234.567`,
      sign: -1,
      isStruckThrough: false,
    })
  })

  it('shows a bank amount that is not a number as it came, unsigned', () => {
    const unreadable = createReviewItem('new', {
      bank: { ...createReviewItem('new').bank, amount: null, raw_amount: 'about 12' },
    })

    expect(getReviewItemAmount(unreadable, 'USD', formatMoved)).toEqual({
      text: 'about 12',
      sign: 0,
      isStruckThrough: false,
    })
  })
})

describe('an amount the bank sent', () => {
  it('formats one the currency holds, and shows one it cannot hold exactly as sent', () => {
    expect(formatBankAmount({ amount: -1800, raw_amount: null }, 'USD', formatMoved)).toBe(`${MINUS}$18.00`)
    expect(formatBankAmount({ amount: null, raw_amount: '-1234.567' }, 'USD', formatMoved)).toBe(`${MINUS}$1,234.567`)
    expect(formatBankAmount({ amount: null, raw_amount: null }, 'USD', formatMoved)).toBe('')
  })
})

describe('the date an item shows', () => {
  it('leaves the year off a date in this year and puts it on one from another', () => {
    expect(formatReviewDate('2026-09-21', '2026-10-05')).toBe('Sep 21')
    expect(formatReviewDate('2025-12-30', '2026-01-02')).toBe('Dec 30, 2025')
  })
})

describe('the backlog notice', () => {
  it('names every paused account, in the order the accounts are given, over any warning', () => {
    const backlogs = [
      createBacklog('savings', 120, { paused: true }),
      createBacklog('everyday', 105, { paused: true }),
      createBacklog('visa', 85, { warned: true }),
    ]

    expect(describeBacklogNotice(backlogs, [EVERYDAY, SAVINGS, { id: 'visa', name: 'Visa' }])).toEqual({
      tone: 'paused',
      text: 'Paused · 105 new to review in Everyday, 120 new to review in Savings. Sync resumes at 50 or fewer.',
    })
  })

  it('warns for an account at 80 or more when none is paused', () => {
    expect(
      describeBacklogNotice(
        [createBacklog('savings', 85, { warned: true }), createBacklog('everyday', 3)],
        [EVERYDAY, SAVINGS],
      ),
    ).toEqual({
      tone: 'warning',
      text: '85 new to review in Savings. Sync pauses at 100.',
    })
  })

  it('says nothing when no account is paused or warned, or the one that is is out of scope', () => {
    expect(describeBacklogNotice([createBacklog('everyday', 79)], [EVERYDAY])).toBeNull()
    expect(describeBacklogNotice([createBacklog('everyday', 105, { paused: true })], [SAVINGS])).toBeNull()
  })
})

describe('the accounts whose items the block reads', () => {
  const accounts = [EVERYDAY, SAVINGS, JOINT, SHARED]

  it('reads every account for a list of every account', () => {
    expect(getReviewAccountIds(accounts, 'user-1', undefined, true)).toBeUndefined()
    expect(getReviewAccountIds(accounts, 'user-1', [], true)).toBeUndefined()
  })

  it('reads only the own personal accounts a list is filtered or fixed to', () => {
    expect(getReviewAccountIds(accounts, 'user-1', ['savings', 'joint', 'shared'], true)).toEqual(['savings'])
    expect(getReviewAccountIds(accounts, 'user-1', ['joint'], true)).toEqual([])
  })

  // Unlinking or disconnecting keeps the account's waiting items, so its own list still shows them
  it('reads an unlinked account a list is fixed to', () => {
    expect(getReviewAccountIds(accounts, 'user-1', ['everyday'], true)).toEqual(['everyday'])
  })

  it('reads nothing where bank sync is neither offered nor linked', () => {
    expect(getReviewAccountIds(accounts, 'user-1', undefined, false)).toEqual([])
    expect(getReviewAccountIds(accounts, 'user-1', ['everyday'], false)).toEqual([])
  })
})

describe('the new item reviewed after another', () => {
  const first = createReviewItem('new', { id: 'first' })
  const correction = createReviewItem('correction', { id: 'correction' })
  const middle = createReviewItem('new', { id: 'middle' })
  const removal = createReviewItem('removal', { id: 'removal' })
  const last = createReviewItem('new', { id: 'last' })
  const items = [first, correction, middle, removal, last]

  it('is the next new item in the block, passing over corrections and removals', () => {
    expect(findNextNewItem(items, 'first')).toBe(middle)
    expect(findNextNewItem(items, 'middle')).toBe(last)
  })

  it('goes back to the first new item before it once none follows', () => {
    expect(findNextNewItem(items, 'last')).toBe(first)
    expect(findNextNewItem([correction, middle, last], 'last')).toBe(middle)
  })

  it('is none when no other new item is loaded', () => {
    expect(findNextNewItem([correction, last, removal], 'last')).toBeNull()
  })
})

describe('accepting a bank change on a split transaction', () => {
  it.each([
    [
      'a split whose amount the bank changed',
      { is_split: true, changed_fields: ['amount' as const] },
      SPLIT_AMOUNT_REASON,
    ],
    ['a split whose date alone the bank changed', { is_split: true, changed_fields: ['date' as const] }, undefined],
    [
      'a split already holding the bank amount',
      {
        is_split: true,
        changed_fields: ['amount' as const],
        current: { date: '2026-09-21', amount: -1250, raw_amount: null, description: '', note: '', merchant: null },
      },
      undefined,
    ],
    ['a transaction that is not split', { changed_fields: ['amount' as const] }, undefined],
  ])('waits on %s with the right reason', (_, overrides, reason) => {
    expect(getSplitAmountReason(createReviewItem('correction', overrides))).toBe(reason)
  })
})
