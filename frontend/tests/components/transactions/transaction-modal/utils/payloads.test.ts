/**
 * Tests the payloads the transaction modal sends, so an edit patch carries only what changed, a
 * transfer pair writes each leg recording the other, the counterparty selection reaches the API as
 * an id and a scope, and Add to ledger sends the amount as entered without naming an account or
 * currency. The server takes them from the bank item
 */
import { describe, expect, it } from 'vitest'
import { OUTSIDE_ACCOUNT_VALUE } from '@/utils/transfers'
import { buildInitialTransactionForm } from '@/components/transactions/transaction-modal/utils/initialForm'
import {
  buildAddReviewItemPayload,
  buildCreateTransactionPayload,
  buildSymmetricTransferPayloads,
  buildUpdateTransactionPatch,
  getSymmetricTransferLegKinds,
} from '@/components/transactions/transaction-modal/utils/payloads'
import { createAccount, createCategory, createTransaction, currencies } from './fixtures'

describe('transaction modal payloads', () => {
  it.each([' existing note ', ` ${'n'.repeat(10001)} `])('keeps untouched notes out of amount edits (%#)', (notes) => {
    const transaction = createTransaction({ notes })
    const form = buildInitialTransactionForm({
      transaction,
      categories: [createCategory({ id: 'groceries' })],
      currencies,
      selectableAccounts: [createAccount({ id: 'checking' })],
      timeZone: undefined,
    })

    expect(buildUpdateTransactionPatch({ ...form, amount: '200.00' }, transaction, 2)).toEqual({
      amount: -20000,
    })
  })

  it.each([
    [' revised ', { notes: 'revised' }],
    ['', { notes: null }],
    ['   ', { notes: null }],
    [' Original ', null],
  ] as const)('normalizes intentionally edited notes (%#)', (notes, expectedPatch) => {
    const transaction = createTransaction({ notes: 'Original' })
    const form = buildInitialTransactionForm({
      transaction,
      categories: [createCategory({ id: 'groceries' })],
      currencies,
      selectableAccounts: [createAccount({ id: 'checking' })],
      timeZone: undefined,
    })

    expect(buildUpdateTransactionPatch({ ...form, notes }, transaction, 2)).toEqual(expectedPatch)
  })

  it('builds minimal edit patches and returns null when the transaction is unchanged', () => {
    const transaction = createTransaction({
      tag_ids: ['tax', 'business'],
      tags: [
        { id: 'tax', group_id: null, name: 'Tax' },
        { id: 'business', group_id: null, name: 'Business' },
      ],
    })
    const unchangedForm = buildInitialTransactionForm({
      transaction,
      categories: [createCategory({ id: 'groceries' })],
      currencies,
      selectableAccounts: [createAccount({ id: 'checking' })],
      timeZone: undefined,
    })

    expect(buildUpdateTransactionPatch(unchangedForm, transaction, 2)).toBeNull()
    expect(
      buildUpdateTransactionPatch(
        {
          ...unchangedForm,
          amount: '200.00',
          direction: 'credit',
          tag_ids: ['business'],
        },
        transaction,
        2,
      ),
    ).toEqual({
      amount: 20000,
      tag_ids: ['business'],
    })
  })

  it('writes the pair into the one chosen account, each leg recording the other', () => {
    const baseForm = {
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
      symmetric_transfer: true,
      counterparty_account_id: 'savings',
    }

    // The one account field is both what the pair is written to and what each leg records, so the
    // two can no longer disagree
    const [fromPayload, toPayload] = buildSymmetricTransferPayloads(baseForm, 2)
    expect(fromPayload).toMatchObject({
      account_id: 'checking',
      amount: -5000,
      counterparty_account_id: 'savings',
      counterparty_account_scope: 'tracked',
    })
    expect(toPayload).toMatchObject({
      account_id: 'savings',
      amount: 5000,
      counterparty_account_id: 'checking',
      counterparty_account_scope: 'tracked',
    })

    // The direction says what happens to the account above, so on a credit the money arrives there
    // and leaves the other, rather than the recorded account always being the one debited
    const [creditFrom, creditTo] = buildSymmetricTransferPayloads({ ...baseForm, direction: 'credit' as const }, 2)
    expect(creditFrom).toMatchObject({ account_id: 'checking', amount: 5000 })
    expect(creditTo).toMatchObject({ account_id: 'savings', amount: -5000 })
  })

  it('splits the counterparty-account selection into an id-and-scope pair for create and update payloads', () => {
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
      counterparty_account_id: OUTSIDE_ACCOUNT_VALUE,
    }

    expect(buildCreateTransactionPayload(transferForm, 2)).toMatchObject({
      counterparty_account_id: null,
      counterparty_account_scope: 'outside',
    })
    expect(buildCreateTransactionPayload({ ...transferForm, counterparty_account_id: 'savings' }, 2)).toMatchObject({
      counterparty_account_id: 'savings',
      counterparty_account_scope: 'tracked',
    })

    const transaction = createTransaction({
      category_id: 'transfer-out',
      counterparty_account_id: 'savings',
      counterparty_account_scope: 'tracked',
    })
    const unchangedForm = buildInitialTransactionForm({
      transaction,
      categories: [createCategory({ id: 'transfer-out', kind: 'transfer' })],
      currencies,
      selectableAccounts: [createAccount({ id: 'checking' })],
      timeZone: undefined,
    })

    // Untouched, so no patch at all
    expect(buildUpdateTransactionPatch(unchangedForm, transaction, 2)).toBeNull()

    // Recording a different account sends the new pair
    expect(
      buildUpdateTransactionPatch({ ...unchangedForm, counterparty_account_id: 'joint-savings' }, transaction, 2),
    ).toMatchObject({ counterparty_account_id: 'joint-savings', counterparty_account_scope: 'tracked' })

    // Clearing the field back to unanswered sends nulls rather than omitting them
    expect(
      buildUpdateTransactionPatch({ ...unchangedForm, counterparty_account_id: '' }, transaction, 2),
    ).toMatchObject({ counterparty_account_id: null, counterparty_account_scope: null })

    // Moving to a non-transfer category leaves the pair out entirely, since the backend clears it itself
    expect(
      buildUpdateTransactionPatch({ ...unchangedForm, kind: 'expense', category_id: 'groceries' }, transaction, 2),
    ).toEqual({ category_id: 'groceries' })
  })
})

describe('the Add to ledger payload', () => {
  // A bank item for $42.10 out, its merchant and category chosen
  const reviewForm = {
    kind: 'expense' as const,
    direction: 'debit' as const,
    account_id: 'everyday',
    category_id: 'groceries',
    merchant_id: 'countdown',
    amount: '42.10',
    currency: 'CAD',
    notes: '',
    date: '2026-09-21',
    tag_ids: [],
    symmetric_transfer: false,
    counterparty_account_id: '',
  }

  it('sends the amount as entered, signed by its direction, and leaves the account and currency to the item', () => {
    expect(buildAddReviewItemPayload({ ...reviewForm, amount: '40.00' }, 2)).toEqual({
      dt: '2026-09-21',
      category_id: 'groceries',
      merchant_id: 'countdown',
      amount: -4000,
      notes: null,
    })
  })

  it('sends the parts of a split item signed by its direction, with the first one lending the item its category and tags', () => {
    const part = { merchant_id: 'countdown', notes: '' }
    const parts = [
      { ...part, key: 'first', category_id: 'groceries', amount: '30.00', tag_ids: ['weekly'] },
      { ...part, key: 'second', category_id: 'household', amount: '12.10', tag_ids: [] },
    ]

    expect(buildAddReviewItemPayload({ ...reviewForm, category_id: '', parts }, 2)).toMatchObject({
      amount: -4210,
      category_id: 'groceries',
      tag_ids: ['weekly'],
      parts: [
        { category_id: 'groceries', merchant_id: 'countdown', amount: -3000, tag_ids: ['weekly'] },
        { category_id: 'household', merchant_id: 'countdown', amount: -1210, tag_ids: [] },
      ],
    })
  })

  it("sends a transfer's other account as an id and a scope", () => {
    expect(
      buildAddReviewItemPayload(
        {
          ...reviewForm,
          kind: 'transfer',
          direction: 'credit',
          category_id: 'transfer',
          amount: '500.00',
          counterparty_account_id: 'savings',
        },
        2,
      ),
    ).toMatchObject({ amount: 50000, counterparty_account_id: 'savings', counterparty_account_scope: 'tracked' })
  })
})

describe('symmetric transfer leg kinds', () => {
  it('gives the recorded account the direction and the other leg its opposite', () => {
    expect(getSymmetricTransferLegKinds('debit')).toEqual(['debit', 'credit'])
    expect(getSymmetricTransferLegKinds('credit')).toEqual(['credit', 'debit'])
  })

  it('agrees with the signs the payloads carry, so a failed leg is described as it was built', () => {
    const form = {
      kind: 'transfer' as const,
      direction: 'credit' as const,
      account_id: 'checking',
      category_id: 'transfer-out',
      merchant_id: 'store',
      amount: '50.00',
      currency: 'CAD',
      notes: '',
      date: '2026-06-11',
      tag_ids: [],
      symmetric_transfer: true,
      counterparty_account_id: 'savings',
    }

    const [recordedKind, otherKind] = getSymmetricTransferLegKinds(form.direction)
    const [recordedPayload, otherPayload] = buildSymmetricTransferPayloads(form, 2)

    expect(recordedKind === 'debit').toBe(recordedPayload.amount < 0)
    expect(otherKind === 'debit').toBe(otherPayload.amount < 0)
  })
})
