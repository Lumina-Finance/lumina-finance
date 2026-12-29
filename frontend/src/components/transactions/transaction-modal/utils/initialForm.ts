import { OUTSIDE_ACCOUNT_VALUE } from '@/utils/transfers'
import type { AccountsOverview } from '@/api/accounts'
import type { BankReviewItem } from '@/api/bank-sync'
import type { Category } from '@/api/categories'
import type { Currency } from '@/api/currency'
import type { Transaction } from '@/api/transactions'
import {
  DEFAULT_DIRECTION_BY_KIND,
  INITIAL_TRANSACTION_FORM,
} from '@/components/transactions/transaction-modal/constants'
import { amountToInputString } from '@/components/transactions/transaction-modal/utils/money'
import { buildRefundNote } from '@/components/transactions/transaction-modal/utils/refund'
import { applyRuleFill } from '@/components/transactions/transaction-modal/utils/ruleFill'
import { buildPartForms } from '@/components/transactions/transaction-modal/utils/split'
import { formatRawAmount } from '@/components/transactions/utils/bankReview'
import { isValueAccount } from '@/utils/accountValue'
import { findCurrencyExponent } from '@/utils/moneyInput'
import type { TransactionFormValues, TransactionModalKind } from '@/components/transactions/transaction-modal/types'
import { getTodayYmd } from '@/utils/date'

interface BuildInitialTransactionFormOptions {
  transaction?: Transaction

  /** The expense a new transaction refunds. It starts as a copy of the expense pointing the other way */
  refundOf?: Transaction

  /** What is left to refund of that expense once its linked refunds are counted, which the refund starts at */
  refundRoom?: number
  categories: Category[]
  currencies: Currency[]
  selectableAccounts: AccountsOverview[]
  defaultAccountId?: string
  defaultCurrency?: string
  // Required rather than optional so a call site has to name the zone it means, since an omitted
  // one falls back to the browser's calendar and dates a new transaction on the wrong day for
  // anyone away from the region their profile names
  timeZone: string | undefined
}

/**
 * Builds create and edit form defaults from the transaction, account, category, and currency state
 */
export function buildInitialTransactionForm({
  transaction,
  refundOf,
  refundRoom,
  categories,
  currencies,
  selectableAccounts,
  defaultAccountId,
  defaultCurrency,
  timeZone,
}: BuildInitialTransactionFormOptions): TransactionFormValues {
  if (!transaction && refundOf) {
    // The money comes back on the day it is entered, so the date is today's rather than the expense's. It starts at
    // what is left to refund, worked out in whole minor units so no cent is lost
    const copy = buildFormFromTransaction(refundOf, categories, currencies)
    const exponent = findCurrencyExponent(currencies, refundOf.currency)
    const refundAccounts = selectableAccounts.filter((account) => !isValueAccount(account))
    return {
      ...copy,

      // An expense whose own account can't take the refund starts it on one that can
      account_id: refundAccounts.some((account) => account.id === copy.account_id)
        ? copy.account_id
        : (refundAccounts[0]?.id ?? ''),
      amount:
        refundRoom === undefined || exponent === null
          ? copy.amount
          : amountToInputString(Math.max(refundRoom, 0), exponent),
      direction: 'credit',
      date: getTodayYmd(timeZone),
      notes: buildRefundNote(refundOf.merchant_name),
    }
  }

  if (!transaction) {
    const defaultAccount = defaultAccountId
      ? selectableAccounts.find((account) => account.id === defaultAccountId && !isValueAccount(account))
      : undefined
    return {
      ...INITIAL_TRANSACTION_FORM,
      account_id: defaultAccount?.id ?? INITIAL_TRANSACTION_FORM.account_id,
      currency: defaultAccount?.currency ?? defaultCurrency ?? INITIAL_TRANSACTION_FORM.currency,
      date: getTodayYmd(timeZone),
    }
  }

  return buildFormFromTransaction(transaction, categories, currencies)
}

function buildFormFromTransaction(
  transaction: Transaction,
  categories: Category[],
  currencies: Currency[],
): TransactionFormValues {
  const category = categories.find((item) => item.id === transaction.category_id)
  // Left blank rather than scaled by an assumed two decimal places, since the stored amount can only be
  // turned into text through the real ones
  const exponent = findCurrencyExponent(currencies, transaction.currency)

  return {
    kind: (category?.kind as TransactionModalKind) ?? 'expense',
    direction: transaction.amount >= 0 ? 'credit' : 'debit',
    account_id: transaction.account_id,
    category_id: transaction.category_id,
    merchant_id: transaction.merchant_id ?? '',
    amount: exponent === null ? '' : amountToInputString(transaction.amount, exponent),
    currency: transaction.currency,
    notes: transaction.notes ?? '',
    date: transaction.dt,
    tag_ids: transaction.tags?.map((tag) => tag.id) ?? transaction.tag_ids,
    symmetric_transfer: false,
    counterparty_account_id:
      transaction.counterparty_account_scope === 'outside'
        ? OUTSIDE_ACCOUNT_VALUE
        : (transaction.counterparty_account_id ?? ''),
    parts: buildPartForms(transaction, exponent),
  }
}

/**
 * Builds the form a new bank item opens with: its account, date and amount as the bank sent them,
 * the kind of the category it is filled with, or Income for money in and Expense otherwise, and the
 * bank's description as the notes, whole. A description longer than the Notes field takes is left for
 * the field's own limit to deal with, so nothing is cut unseen. Merchant, category and tags start with
 * what the user's import rules give the item, and empty where no rule gave one
 *
 * An amount sent with more decimal places than the currency holds, or one in a currency the table
 * doesn't carry, starts empty for the user to enter, its direction still following the bank's sign
 *
 * @param currency - The currency of the item's account, the one the amount is in
 */
export function buildReviewItemForm(
  item: Pick<BankReviewItem, 'account_id' | 'bank' | 'rule_fill'> &
    Partial<Pick<BankReviewItem, 'source' | 'counterparty_account_id' | 'counterparty_account_scope'>>,
  currency: string,
  currencies: Currency[],
): TransactionFormValues {
  const { amount, raw_amount: rawAmount } = item.bank
  const sign = amount === null ? formatRawAmount(rawAmount ?? '', currency).sign : Math.sign(amount)
  const kind: TransactionModalKind = sign > 0 ? 'income' : 'expense'
  const exponent = findCurrencyExponent(currencies, currency)

  return applyRuleFill(
    {
      ...INITIAL_TRANSACTION_FORM,
      kind,
      direction: DEFAULT_DIRECTION_BY_KIND[kind],
      account_id: item.account_id,
      amount: amount === null || exponent === null ? '' : amountToInputString(amount, exponent),
      currency,
      date: item.bank.date,
      // A bank's text is kept as the note. A file row's text is its merchant, so only the file's own note is
      notes: item.source === 'file' ? (item.bank.note ?? '') : item.bank.description,
      counterparty_account_id:
        item.counterparty_account_scope === 'outside'
          ? OUTSIDE_ACCOUNT_VALUE
          : (item.counterparty_account_id ?? INITIAL_TRANSACTION_FORM.counterparty_account_id),
    },
    item.rule_fill,
  )
}
