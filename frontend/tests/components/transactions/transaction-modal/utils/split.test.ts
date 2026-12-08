/**
 * Tests the edit window's split: what is left to split as the parts change, the message that holds a
 * save back, and the parts a save sends. These catch a save that sends parts not adding up to the
 * amount, or a part signed against the transaction. The server would refuse either only after the
 * user pressed Save
 */
import { describe, expect, it } from 'vitest'
import { buildInitialTransactionForm } from '@/components/transactions/transaction-modal/utils/initialForm'
import {
  buildCreateTransactionPayload,
  buildUpdateTransactionPatch,
} from '@/components/transactions/transaction-modal/utils/payloads'
import {
  getPartsError,
  getSplitBlockedReason,
  getSplitRemainder,
  removeSplit,
  startSplit,
} from '@/components/transactions/transaction-modal/utils/split'
import { validateTransactionForm } from '@/components/transactions/transaction-modal/utils/validation'
import type { TransactionFormValues } from '@/components/transactions/transaction-modal/types'
import { createAccount, createCategory, createTransaction, currencies } from './fixtures'

const formatAmount = (minorUnits: number) => `$${(minorUnits / 100).toFixed(2)}`

/** A $120.00 Costco expense in groceries, split into groceries and household for the amounts given */
function splitForm(...amounts: string[]): TransactionFormValues {
  const form = buildInitialTransactionForm({
    transaction: createTransaction({ amount: -12000, merchant_id: 'costco', category_id: 'groceries' }),
    categories: [createCategory({ id: 'groceries' }), createCategory({ id: 'household' })],
    currencies,
    selectableAccounts: [createAccount({ id: 'checking' })],
    timeZone: undefined,
  })
  const parts = startSplit(form)
  const categories = ['groceries', 'household', 'garden']
  return {
    ...form,
    parts: amounts.map((amount, index) => ({
      ...(parts[index] ?? parts[1]),
      key: `p${index}`,
      amount,
      category_id: categories[index],
    })),
  }
}

describe('splitting a transaction in its edit window', () => {
  it('starts with the transaction in the first part and an empty second part', () => {
    const [first, second] = startSplit({ ...splitForm('1'), parts: null, tag_ids: ['weekly'] })

    expect([first.category_id, first.merchant_id, first.amount, first.tag_ids]).toEqual([
      'groceries',
      'costco',
      '120.00',
      ['weekly'],
    ])
    expect([second.category_id, second.merchant_id, second.amount]).toEqual(['', 'costco', ''])
  })

  it.each([
    [['80.00', '40.00'], 0, undefined],
    [['80.00', '39.99'], 1, 'Please split the $0.01 left across the parts'],
    [['80.00', '40.01'], -1, 'Please take $0.01 off the parts'],
    [['80.00', ''], 4000, 'Each part must be more than zero'],
  ])('reads parts %j as %i cents left and says %s', (amounts, remainder, error) => {
    const form = splitForm(...amounts)

    expect(getSplitRemainder(form, 2)).toBe(remainder)
    expect(getPartsError(form, 2, formatAmount)).toBe(error)
  })

  it('asks for a category on each part before the amounts', () => {
    const form = splitForm('80.00', '40.00')
    form.parts![1].category_id = ''

    expect(getPartsError(form, 2, formatAmount)).toBe('Select a category for each part')
  })

  it('sends a new split with each part signed the way the transaction goes, and the first part as its category', () => {
    const payload = buildCreateTransactionPayload(splitForm('80.00', '40.00'), 2)

    expect(payload.category_id).toBe('groceries')
    expect(payload.parts?.map((part) => [part.category_id, part.merchant_id, part.amount])).toEqual([
      ['groceries', 'costco', -8000],
      ['household', 'costco', -4000],
    ])
  })

  it('sends the parts instead of the category, merchant and tags when an edit splits a transaction', () => {
    const transaction = createTransaction({ amount: -12000, merchant_id: 'costco', category_id: 'groceries' })

    const patch = buildUpdateTransactionPatch({ ...splitForm('80.00', '40.00'), merchant_id: 'ikea' }, transaction, 2)

    expect(Object.keys(patch ?? {})).toEqual(['parts'])
  })

  it('sends no parts when the saved ones are unchanged, and an empty list when the split is removed', () => {
    const transaction = createTransaction({
      amount: -12000,
      is_split: true,
      parts: [
        createTransaction({ id: 'a', amount: -8000, category_id: 'groceries', merchant_id: 'costco', tag_ids: [] }),
        createTransaction({ id: 'b', amount: -4000, category_id: 'household', merchant_id: 'costco', tag_ids: [] }),
      ],
    })
    const form = buildInitialTransactionForm({
      transaction,
      categories: [createCategory({ id: 'groceries' })],
      currencies,
      selectableAccounts: [createAccount({ id: 'checking' })],
      timeZone: undefined,
    })

    expect(buildUpdateTransactionPatch(form, transaction, 2)).toBeNull()
    expect(buildUpdateTransactionPatch(removeSplit(form), transaction, 2)?.parts).toEqual([])
  })

  it.each([
    [{ kind: 'transfer' as const }, {}, false, "Transfers can't be split"],
    [{}, {}, true, 'Only transactions in your own accounts can be split'],
    [{}, { refund_transaction_ids: ['refund'] }, false, "Please unlink this expense's refunds before splitting it"],
    [{}, { refund_of_transaction_id: 'expense' }, false, 'Please unlink this refund before splitting it'],
    [{ parts: splitForm('1').parts }, {}, false, 'This transaction is already split'],
    [{}, {}, false, undefined],
  ])(
    'greys the Split button out with the reason the server gives (%#)',
    (formChange, transactionChange, isGroup, reason) => {
      const form = { ...splitForm('1'), parts: null, ...formChange }

      expect(getSplitBlockedReason(form, createTransaction(transactionChange), isGroup)).toBe(reason)
    },
  )
})

describe('a split made while adding a transaction', () => {
  it('asks for no category of its own, since each part carries one', () => {
    const form = { ...splitForm('80.00', '40.00'), category_id: '' }

    expect(validateTransactionForm(form).category_id).toBeUndefined()
    expect(validateTransactionForm({ ...form, parts: null }).category_id).toBe('Select a category')
  })

  // A split transaction can't hold a link, so a link folded away out of sight would make Save fail
  it('greys the Split button out while the window holds a refund link not yet saved', () => {
    const form = { ...splitForm('1'), parts: null }

    expect(getSplitBlockedReason(form, createTransaction({}), false, false, true)).toBe(
      'Please save or remove the unsaved links before splitting this transaction',
    )
    expect(getSplitBlockedReason(form, createTransaction({}), false, false, false)).toBeUndefined()
  })

  it('greys the Split button out in the refund window', () => {
    const form = { ...splitForm('1'), parts: null }

    expect(getSplitBlockedReason(form, undefined, false, true)).toBe("A refund linked to an expense can't be split")
  })
})
