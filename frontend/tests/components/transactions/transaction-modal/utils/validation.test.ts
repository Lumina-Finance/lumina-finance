/**
 * Tests transaction form validation, so the required fields and the counterparty-account answer a
 * transfer has to carry cannot drift from the category it is recorded under
 *
 * The required-fields case also builds a payload, since what validation lets through is only worth
 * anything if the payload built from it is the one the API expects
 */
import { describe, expect, it } from 'vitest'
import { TRANSACTION_NOTES_MAX_LENGTH, TRANSACTION_NOTES_TOO_LONG_MESSAGE } from '@/api/transactions'
import { buildCreateTransactionPayload } from '@/components/transactions/transaction-modal/utils/payloads'
import {
  getTransactionProblems,
  validateTransactionForm,
} from '@/components/transactions/transaction-modal/utils/validation'
import { createAccount } from './fixtures'

describe('transaction form validation', () => {
  it('validates required fields and positive amounts before creating payloads', () => {
    expect(
      validateTransactionForm({
        kind: 'expense',
        direction: 'debit',
        account_id: '',
        category_id: '',
        merchant_id: '',
        amount: '0',
        currency: '',
        notes: '',
        date: '',
        tag_ids: [],
        symmetric_transfer: false,
        counterparty_account_id: '',
      }),
    ).toEqual({
      account_id: 'Select an account',
      category_id: 'Select a category',
      merchant_id: 'Select or create a merchant',
      amount: 'Amount must be greater than zero',
      currency: 'Select a currency',
      date: 'Select a date',
    })

    expect(
      buildCreateTransactionPayload(
        {
          kind: 'expense',
          direction: 'debit',
          account_id: 'checking',
          category_id: 'groceries',
          merchant_id: 'store',
          amount: '123.45',
          currency: 'CAD',
          notes: ' Weekly groceries ',
          date: '2026-06-11',
          tag_ids: ['tax'],
          symmetric_transfer: false,
          counterparty_account_id: '',
        },
        2,
      ),
    ).toEqual({
      account_id: 'checking',
      dt: '2026-06-11',
      category_id: 'groceries',
      merchant_id: 'store',
      amount: -12345,
      currency: 'CAD',
      notes: 'Weekly groceries',
      tag_ids: ['tax'],
    })
  })

  it('refuses a typed date outside the window every date must sit in, on the date field', () => {
    const form = {
      kind: 'expense' as const,
      direction: 'debit' as const,
      account_id: 'checking',
      category_id: 'groceries',
      merchant_id: 'store',
      amount: '12.00',
      currency: 'CAD',
      notes: '',
      date: '2026-03-15',
      tag_ids: [],
      symmetric_transfer: false,
      counterparty_account_id: '',
    }
    const today = '2026-06-10'
    const dateError = (date: string) => validateTransactionForm({ ...form, date }, { today }).date

    expect(dateError('2026-03-15')).toBeUndefined()
    expect(dateError('1900-01-01')).toBeUndefined()
    expect(dateError('2036-06-10')).toBeUndefined()
    expect(dateError('1850-01-01')).toBe('Must be on or after Jan 1, 1900')
    expect(dateError('2040-01-01')).toBe('Must be within ten years of today')
  })

  it('refuses notes over the limit on the notes field, counted in characters and after trimming', () => {
    const form = {
      kind: 'expense' as const,
      direction: 'debit' as const,
      account_id: 'checking',
      category_id: 'groceries',
      merchant_id: 'store',
      amount: '12.00',
      currency: 'CAD',
      notes: '',
      date: '2026-03-15',
      tag_ids: [],
      symmetric_transfer: false,
      counterparty_account_id: '',
    }
    const notesError = (notes: string) => validateTransactionForm({ ...form, notes }).notes

    expect(notesError('n'.repeat(TRANSACTION_NOTES_MAX_LENGTH))).toBeUndefined()
    expect(notesError('n'.repeat(TRANSACTION_NOTES_MAX_LENGTH + 1))).toBe(TRANSACTION_NOTES_TOO_LONG_MESSAGE)

    // An emoji is one character to the server, though two UTF-16 units to the browser
    expect(notesError('😀'.repeat(TRANSACTION_NOTES_MAX_LENGTH))).toBeUndefined()

    // The form sends its notes trimmed, so spaces around a note at the limit do not count
    expect(notesError(` ${'n'.repeat(TRANSACTION_NOTES_MAX_LENGTH)} `)).toBeUndefined()
  })

  // An edit sends the notes only when they changed, so a note saved before the limit stays as it is
  it('lets an edit keep a saved note over the limit and refuses one changed to another over it', () => {
    const form = {
      kind: 'expense' as const,
      direction: 'debit' as const,
      account_id: 'checking',
      category_id: 'groceries',
      merchant_id: 'store',
      amount: '12.00',
      currency: 'CAD',
      notes: '',
      date: '2026-03-15',
      tag_ids: [],
      symmetric_transfer: false,
      counterparty_account_id: '',
    }
    const saved = 'n'.repeat(TRANSACTION_NOTES_MAX_LENGTH + 200)

    expect(validateTransactionForm({ ...form, notes: saved }, { savedNotes: saved }).notes).toBeUndefined()
    expect(validateTransactionForm({ ...form, notes: `${saved}!` }, { savedNotes: saved }).notes).toBe(
      TRANSACTION_NOTES_TOO_LONG_MESSAGE,
    )
    expect(validateTransactionForm({ ...form, notes: saved }, { savedNotes: null }).notes).toBe(
      TRANSACTION_NOTES_TOO_LONG_MESSAGE,
    )
    // A space typed at the end sends no notes either, since the save trims them before comparing
    expect(validateTransactionForm({ ...form, notes: `${saved} ` }, { savedNotes: saved }).notes).toBeUndefined()

    // A saved note with a line break at its end is the text the form opens with, so it is not a change either
    const savedWithBreak = `${saved}\n`
    expect(
      validateTransactionForm({ ...form, notes: savedWithBreak }, { savedNotes: savedWithBreak }).notes,
    ).toBeUndefined()
  })

  it('requires a counterparty-account answer on every transfer that is not Balance Adjustment', () => {
    const transferForm = {
      kind: 'transfer' as const,
      direction: 'debit' as const,
      account_id: 'checking',
      category_id: 'transfer-out',
      merchant_id: 'store',
      amount: '50.00',
      currency: 'CAD',
      notes: '',
      date: '2026-06-11',
      tag_ids: [],
      symmetric_transfer: false,
      counterparty_account_id: '',
    }

    // A transfer with no answer fails validation, on an edit as much as on a create, which is what
    // brings transactions recorded before the field existed onto the new footing
    expect(validateTransactionForm(transferForm).counterparty_account_id).toBe('Select where the money went')

    // Balance Adjustment has no counterparty, so it is never required
    expect(
      validateTransactionForm(transferForm, { isBalanceAdjustmentCategory: true }).counterparty_account_id,
    ).toBeUndefined()

    // Ticking the checkbox makes this field the receiving account, so it is the one field asked
    // for either way rather than a second one appearing beside it
    const symmetricForm = { ...transferForm, symmetric_transfer: true }
    expect(validateTransactionForm(symmetricForm).counterparty_account_id).toBe('Select where the money went')

    // Answering it once the checkbox is ticked clears the requirement, same as the standalone case
    expect(
      validateTransactionForm({ ...symmetricForm, counterparty_account_id: 'savings' }).counterparty_account_id,
    ).toBeUndefined()

    // Picking the transaction's own account as the counterparty is always rejected
    expect(
      validateTransactionForm({ ...transferForm, counterparty_account_id: 'checking' }).counterparty_account_id,
    ).toBe('Choose a different account')
  })
})

describe('refund limit', () => {
  const refundForm = {
    kind: 'expense' as const,
    direction: 'credit' as const,
    account_id: 'account',
    category_id: 'groceries',
    merchant_id: 'store',
    amount: '25.01',
    currency: 'CAD',
    notes: '',
    date: '2026-06-11',
    tag_ids: [],
    symmetric_transfer: false,
    counterparty_account_id: '',
  }
  const refundLimit = { minor: 2500, exponent: 2, message: 'Only $25.00 is left to refund' }

  it('refuses an amount past what is left to refund and accepts one that fills it', () => {
    expect(validateTransactionForm(refundForm, { refundLimit }).amount).toBe('Only $25.00 is left to refund')
    expect(validateTransactionForm({ ...refundForm, amount: '25.00' }, { refundLimit }).amount).toBeUndefined()
  })
})

describe('transaction problems', () => {
  const pairForm = {
    kind: 'transfer' as const,
    direction: 'debit' as const,
    account_id: 'from',
    category_id: 'transfer-out',
    merchant_id: 'store',
    amount: '50.00',
    currency: 'CAD',
    notes: '',
    date: '2026-06-11',
    tag_ids: [],
    symmetric_transfer: true,
    counterparty_account_id: 'to',
  }
  const from = createAccount({ id: 'from', currency: 'CAD' })

  it('marks the receiving account of a new pair that cannot hold the same amount', () => {
    expect(
      getTransactionProblems(pairForm, {
        editing: false,
        selectedAccount: from,
        selectedCounterpartyAccount: createAccount({ id: 'to', currency: 'JPY' }),
      }),
    ).toEqual({ counterparty_account_id: 'Both accounts must use the same currency' })
  })

  it('leaves a pair of matching accounts and an edit of a recorded one unmarked', () => {
    expect(
      getTransactionProblems(pairForm, {
        editing: false,
        selectedAccount: from,
        selectedCounterpartyAccount: createAccount({ id: 'to', currency: 'CAD' }),
      }),
    ).toEqual({})
    expect(
      getTransactionProblems(pairForm, {
        editing: true,
        selectedAccount: from,
        selectedCounterpartyAccount: createAccount({ id: 'to', currency: 'JPY' }),
      }),
    ).toEqual({})
  })

  describe("the date of a property's value", () => {
    const today = '2026-06-11'
    const tomorrow = '2026-06-12'
    const house = createAccount({ id: 'house', account_type: 'property' })
    const readDateProblem = (date: string, selectedAccount = house, stored?: { account_id: string; dt: string }) =>
      getTransactionProblems(
        { ...pairForm, account_id: selectedAccount.id, symmetric_transfer: false, counterparty_account_id: '', date },
        {
          editing: stored !== undefined,
          stored,
          today,
          isBalanceAdjustmentCategory: true,
          selectedAccount,
          selectedCounterpartyAccount: undefined,
        },
      ).date

    it('can be today at the latest, where other accounts take a later one', () => {
      expect(readDateProblem(today)).toBeUndefined()
      expect(readDateProblem(tomorrow)).toBe("Can't be after today")
      expect(readDateProblem(tomorrow, from)).toBeUndefined()
    })

    it('keeps a later date it was already saved with, and takes no other', () => {
      expect(readDateProblem(tomorrow, house, { account_id: 'house', dt: tomorrow })).toBeUndefined()
      expect(readDateProblem(tomorrow, house, { account_id: 'house', dt: today })).toBe("Can't be after today")
      expect(readDateProblem(tomorrow, house, { account_id: 'from', dt: tomorrow })).toBe("Can't be after today")
    })
  })
})
