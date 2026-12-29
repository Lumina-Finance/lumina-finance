import type { AccountsOverview } from '@/api/accounts'
import { TRANSACTION_NOTES_MAX_LENGTH, TRANSACTION_NOTES_TOO_LONG_MESSAGE, type Transaction } from '@/api/transactions'
import { isValueAccount } from '@/utils/accountValue'
import { doesTransferRecordCounterpartyAccount } from '@/utils/transfers'
import { getDateWindowError } from '@/utils/dateWindow'
import { amountInputToMinorUnits } from '@/components/transactions/transaction-modal/utils/money'
import { getPartsError } from '@/components/transactions/transaction-modal/utils/split'
import type {
  TransactionFormFieldErrors,
  TransactionFormValues,
} from '@/components/transactions/transaction-modal/types'

/** Why a property or vehicle's value takes no date after today, under the field and on the calendar's days */
export const VALUE_DATE_AFTER_TODAY_MESSAGE = "Can't be after today"

/**
 * Reports whether the form is recording a transfer into both accounts at once
 */
export function isSymmetricTransferForm(form: TransactionFormValues): boolean {
  return form.kind === 'transfer' && form.symmetric_transfer
}

interface ValidateTransactionFormOptions {
  isAmountLocked?: boolean
  isBalanceAdjustmentCategory?: boolean

  /**
   * Today in the user's own zone. The date's window is counted from it. Left out, the date is checked for being
   * present only
   */
  today?: string

  /**
   * What is left to refund of the expense a new refund is for, so one that passes it is refused here,
   * as the server would refuse it
   */
  refundLimit?: { minor: number; exponent: number; message: string }

  /**
   * The notes a transaction being edited is saved with, null where it has none. Left out for a new
   * transaction, whose notes are always sent
   */
  savedNotes?: string | null

  /**
   * The decimal places of the transaction's currency and how to write an amount in it, so the parts
   * of a split can be added up and what is left named
   */
  partsMoney?: { exponent: number | null; formatAmount: (minorUnits: number) => string }
}

/**
 * Validates fields required before a transaction can be sent to the API
 */
export function validateTransactionForm(
  form: TransactionFormValues,
  options: ValidateTransactionFormOptions = {},
): TransactionFormFieldErrors {
  const {
    isAmountLocked = false,
    isBalanceAdjustmentCategory = false,
    refundLimit,
    savedNotes,
    today,
    partsMoney,
  } = options
  const errors: TransactionFormFieldErrors = {}
  if (!form.account_id) errors.account_id = 'Select an account'
  // While split, each part takes its own category in place of the transaction's hidden field
  if (!form.category_id && !form.parts) errors.category_id = 'Select a category'
  if (!form.merchant_id) errors.merchant_id = 'Select or create a merchant'

  // A locked amount is blank, disabled and left out of the update, so requiring one here would block
  // every other edit to the transaction
  if (!isAmountLocked) {
    if (!form.amount) errors.amount = 'Enter an amount'
    else {
      const amount = Number.parseFloat(form.amount)
      if (!Number.isFinite(amount) || amount <= 0) errors.amount = 'Amount must be greater than zero'
      else if (refundLimit) {
        const minor = amountInputToMinorUnits(form.amount, refundLimit.exponent)
        if (minor !== null && minor > refundLimit.minor) errors.amount = refundLimit.message
      }
    }
  }
  if (!form.currency) errors.currency = 'Select a currency'

  // Counted as the server counts, on the text the form sends. An edit sends the notes only when they
  // differ from the saved ones as typed and once trimmed, so a transaction already holding a longer
  // note saves with it untouched, even one with spaces or a line break at an end
  const areNotesUnchanged =
    savedNotes !== undefined &&
    (form.notes === (savedNotes ?? '') || (form.notes.trim() || null) === (savedNotes || null))
  if (!areNotesUnchanged && [...form.notes.trim()].length > TRANSACTION_NOTES_MAX_LENGTH) {
    errors.notes = TRANSACTION_NOTES_TOO_LONG_MESSAGE
  }
  if (!form.date) errors.date = 'Select a date'
  else if (today) {
    const windowError = getDateWindowError(form.date, today)
    if (windowError) errors.date = windowError
  }

  // The recorded account doubles as the receiving one when the checkbox is ticked, so there is a
  // single account field either way and nothing to keep in agreement
  if (doesTransferRecordCounterpartyAccount(form.kind, isBalanceAdjustmentCategory)) {
    // Editing answers this too, so a transfer recorded before the field existed says where the
    // money went the next time it is touched at all
    if (!form.counterparty_account_id) {
      errors.counterparty_account_id =
        form.direction === 'debit' ? 'Select where the money went' : 'Select where the money came from'
    } else if (form.counterparty_account_id === form.account_id) {
      errors.counterparty_account_id = 'Choose a different account'
    }
  }
  if (form.parts) {
    const partsError = getPartsError(form, partsMoney?.exponent ?? null, partsMoney?.formatAmount ?? String)
    if (partsError) errors.parts = partsError
  }
  return errors
}

interface TransactionProblemsOptions extends ValidateTransactionFormOptions {
  editing: boolean

  /** The transaction being edited as it is saved, absent when creating */
  stored?: Pick<Transaction, 'account_id' | 'dt'>
  selectedAccount: AccountsOverview | undefined
  selectedCounterpartyAccount: AccountsOverview | undefined
}

/**
 * Everything wrong with the form right now: its required fields, and for a new paired transfer
 * whether the two accounts can hold the same amount
 *
 * A property or vehicle's value is entered as of today at the latest, so it takes no later date. A
 * transaction already saved with one keeps it, as the server lets it
 *
 * Ticking the checkbox creates a real transaction in the recorded account, so that account has to be
 * one the amount is valid in. Both accounts have to be loaded to compare them
 */
export function getTransactionProblems(
  form: TransactionFormValues,
  { editing, stored, selectedAccount, selectedCounterpartyAccount, ...options }: TransactionProblemsOptions,
): TransactionFormFieldErrors {
  const problems = validateTransactionForm(form, options)
  const keepsItsPlace = stored?.account_id === form.account_id && stored.dt === form.date
  const isAfterToday = options.today !== undefined && form.date > options.today
  if (!problems.date && isAfterToday && isValueAccount(selectedAccount) && !keepsItsPlace) {
    problems.date = VALUE_DATE_AFTER_TODAY_MESSAGE
  }
  if (!editing && isSymmetricTransferForm(form) && !problems.counterparty_account_id) {
    const accountError = getSymmetricTransferAccountError(selectedAccount, selectedCounterpartyAccount)
    if (accountError) problems.counterparty_account_id = accountError
  }
  return problems
}

/**
 * Validates the receiving account against the originating account for a symmetric transfer
 *
 * The two legs share a currency and a group so a single amount, category, and tag set apply to
 * both. It returns the receiving-account error message, or undefined when the pair is valid
 */
export function getSymmetricTransferAccountError(
  fromAccount: AccountsOverview | undefined,
  toAccount: AccountsOverview | undefined,
): string | undefined {
  if (!fromAccount || !toAccount) return undefined
  if (toAccount.currency !== fromAccount.currency) return 'Both accounts must use the same currency'
  if (toAccount.group_id !== fromAccount.group_id) return 'Both accounts must be in the same group'
  return undefined
}
