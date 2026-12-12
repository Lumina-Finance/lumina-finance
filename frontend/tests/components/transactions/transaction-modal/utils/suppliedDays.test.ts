/**
 * Guards the days the transaction modal refuses because a linked account's bank supplies them, so a
 * manual entry can't duplicate a bank transaction, while an edit that dates nothing anew, a
 * bank-imported transaction's own date and every day before the import start stay open
 */
import { describe, expect, it } from 'vitest'
import type { Transaction } from '@/api/transactions'
import { INITIAL_TRANSACTION_FORM } from '@/components/transactions/transaction-modal/constants'
import type { TransactionFormValues } from '@/components/transactions/transaction-modal/types'
import {
  getShownSuppliedDaysError,
  getSuppliedDays,
  type SuppliedDays,
} from '@/components/transactions/transaction-modal/utils/suppliedDays'
import { BANK_SOURCE, createAccount, createTransaction } from './fixtures'

const TODAY = '2026-10-04'
const EVERYDAY = createAccount({ id: 'everyday', name: 'Everyday' })
const SAVINGS = createAccount({ id: 'savings', name: 'Savings' })
const VISA = createAccount({ id: 'visa', name: 'Visa' })
const JOINT_SAVINGS = createAccount({ id: 'joint-savings', name: 'Joint Savings' })
const ACCOUNTS = [EVERYDAY, SAVINGS, VISA, JOINT_SAVINGS]
const LINKS = new Map([
  [EVERYDAY.id, { import_start: '2026-06-01' }],
  [VISA.id, { import_start: '2026-09-01' }],
  [JOINT_SAVINGS.id, { import_start: '2026-09-01' }],
])

/**
 * Writes a date as the message does, with non-breaking spaces, so a narrow field never wraps it
 * between its month and its day
 */
function unbroken(date: string): string {
  return date.replaceAll(' ', ' ')
}

// A struck day gives only its reason. The form's message adds the step to take instead
const EVERYDAY_REASON = `Bank sync adds this account's transactions from ${unbroken('Jun 1, 2026')} onward, so they can't be added by hand`
const STEP = 'Please choose an earlier date or another account.'
const EVERYDAY_MESSAGE = `${EVERYDAY_REASON}. ${STEP}`

/** The reason a struck day gives when the message names the account it means */
function namedReason(account: string, date: string): string {
  return `Bank sync adds ${account}'s transactions from ${unbroken(date)} onward, so they can't be added by hand`
}

/**
 * Works out the refused days for a form recorded in Everyday unless it says otherwise, finding its
 * accounts by id as the modal does
 */
function check(overrides: Partial<TransactionFormValues>, transaction?: Transaction): SuppliedDays {
  const form = { ...INITIAL_TRANSACTION_FORM, account_id: EVERYDAY.id, ...overrides }
  const findAccount = (id: string | null) => ACCOUNTS.find((account) => account.id === id)
  return getSuppliedDays({
    form,
    transaction,
    recordedAccount: findAccount(form.account_id),
    counterpartyAccount: findAccount(form.counterparty_account_id),
    linksByAccount: LINKS,
  })
}

function expectNothingRefused(days: SuppliedDays) {
  expect(days.message).toBeNull()
  expect(days.isDateDisabled).toBeFalsy()
  expect(days.getDateDisabledReason).toBeFalsy()
}

// A new transfer recorded in both accounts
function pair(accountId: string, counterpartyAccountId: string, date: string, symmetric_transfer = true) {
  return check({
    kind: 'transfer',
    account_id: accountId,
    counterparty_account_id: counterpartyAccountId,
    symmetric_transfer,
    date,
  })
}

describe('days a linked account’s bank supplies', () => {
  it.each([
    ['the day before the import start', '2026-05-31', null],
    ['the import start', '2026-06-01', EVERYDAY_MESSAGE],
    ['today', TODAY, EVERYDAY_MESSAGE],
    ['tomorrow', '2026-10-05', EVERYDAY_MESSAGE],
    ['a day next year', '2027-03-01', EVERYDAY_MESSAGE],
  ])('treats %s alike in the date and the calendar', (_, date, message) => {
    const days = check({ date })

    expect(days.message).toBe(message)
    expect(days.isDateDisabled?.(date)).toBe(message !== null)
  })

  it('gives each refused day its reason, worded for the account that supplies it, and none for an open day', () => {
    const days = check({ date: '2026-05-31' })

    expect(days.getDateDisabledReason?.('2026-05-31')).toBeNull()
    expect(days.getDateDisabledReason?.('2026-06-01')).toBe(EVERYDAY_REASON)
    expect(days.getDateDisabledReason?.(TODAY)).toBe(EVERYDAY_REASON)
    expect(days.getDateDisabledReason?.('2026-10-05')).toBe(EVERYDAY_REASON)
  })

  it('words a refused day for the other account of a new pair, not the form’s current date', () => {
    // The form's own date is open, yet pressing a day Visa's bank supplies still says which account it means
    const days = pair(SAVINGS.id, VISA.id, '2026-08-15')

    expect(days.message).toBeNull()
    expect(days.getDateDisabledReason?.('2026-09-15')).toBe(namedReason('Visa', 'Sep 1, 2026'))
  })

  it('leaves an account without a link alone', () => {
    expectNothingRefused(check({ account_id: SAVINGS.id, date: '2026-07-12' }))
  })

  it('lets an edit keep an in-range date and account, and checks a changed date', () => {
    const transaction = createTransaction({ account_id: EVERYDAY.id, dt: '2026-06-15' })

    expect(check({ date: '2026-06-15' }, transaction).message).toBeNull()
    expect(check({ date: '2026-06-16' }, transaction).message).toBe(EVERYDAY_MESSAGE)
  })

  it('checks a transaction moved into the linked account on the date it keeps', () => {
    const transaction = createTransaction({ account_id: SAVINGS.id, dt: '2026-07-12' })

    expect(check({ date: '2026-07-12' }, transaction).message).toBe(EVERYDAY_MESSAGE)
  })

  it('leaves a bank-imported transaction’s date to the bank while it stays in its account', () => {
    const transaction = createTransaction({ account_id: EVERYDAY.id, dt: '2026-07-12', bank_source: BANK_SOURCE })

    expectNothingRefused(check({ date: '2026-07-13' }, transaction))
  })

  it('checks a bank-imported transaction moving out of an account no longer linked, and not one leaving a linked account', () => {
    const movedFrom = (from: string) =>
      check({ date: '2026-07-12' }, createTransaction({ account_id: from, dt: '2026-07-12', bank_source: BANK_SOURCE }))

    // Leaving a linked account is refused on the account field for the move itself, whatever the date
    expect(movedFrom(SAVINGS.id).message).toBe(EVERYDAY_MESSAGE)
    expect(movedFrom(VISA.id).message).toBeNull()
  })

  it('checks the other account of a new symmetric transfer, naming it', () => {
    const days = pair(SAVINGS.id, VISA.id, '2026-09-15')

    expect(days.message).toBe(`${namedReason('Visa', 'Sep 1, 2026')}. ${STEP}`)
    expect(days.isDateDisabled?.('2026-09-15')).toBe(true)
    expectNothingRefused(pair(SAVINGS.id, VISA.id, '2026-09-15', false))
  })

  it('names an account ending in "s" as its owner without a second "s"', () => {
    expect(pair(SAVINGS.id, JOINT_SAVINGS.id, '2026-09-15').message).toBe(
      `Bank sync adds Joint Savings' transactions from ${unbroken('Sep 1, 2026')} onward, so they can't be added by hand. ${STEP}`,
    )
  })

  it('checks both linked accounts of a new pair, each from its own start, naming the recorded one first', () => {
    // Visa's bank supplies nothing before September, Everyday's does from June
    const july = pair(VISA.id, EVERYDAY.id, '2026-07-01')
    expect(july.message).toBe(`${namedReason('Everyday', 'Jun 1, 2026')}. ${STEP}`)
    expect(july.isDateDisabled?.('2026-07-01')).toBe(true)

    // Both supply mid-September, and the message names the account the transfer is recorded in
    expect(pair(VISA.id, EVERYDAY.id, '2026-09-15').message).toBe(`${namedReason('Visa', 'Sep 1, 2026')}. ${STEP}`)
  })

  it('leaves the other account alone when a transfer is edited, since only the one transaction changes', () => {
    const days = check(
      {
        kind: 'transfer',
        account_id: SAVINGS.id,
        counterparty_account_id: VISA.id,
        symmetric_transfer: true,
        date: '2026-09-15',
      },
      createTransaction({ account_id: SAVINGS.id, dt: '2026-08-20' }),
    )

    expectNothingRefused(days)
  })
})

/**
 * Guards when the form shows the message under its date row. It showed only after a press, so a
 * person filled in a whole transaction before learning its date could not be saved
 */
describe('the supplied-days message the form shows', () => {
  it('shows as soon as the account and date fall on supplied days, with no form problem to wait for', () => {
    expect(getShownSuppliedDaysError(check({ date: TODAY }), undefined)).toBe(EVERYDAY_MESSAGE)
  })

  it('shows as soon as the account switches to a linked one on a date already entered', () => {
    expect(getShownSuppliedDaysError(check({ account_id: SAVINGS.id, date: TODAY }), undefined)).toBeNull()
    expect(getShownSuppliedDaysError(check({ account_id: EVERYDAY.id, date: TODAY }), undefined)).toBe(EVERYDAY_MESSAGE)
  })

  it('waits while the form has a date problem of its own, such as a partly typed date', () => {
    expect(getShownSuppliedDaysError(check({ date: TODAY }), 'Enter a full date')).toBeNull()
  })

  it('shows nothing on a day the bank does not supply', () => {
    expect(getShownSuppliedDaysError(check({ date: '2026-05-31' }), undefined)).toBeNull()
  })
})
