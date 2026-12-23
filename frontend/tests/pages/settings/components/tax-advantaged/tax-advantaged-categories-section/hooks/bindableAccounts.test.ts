/**
 * Tests which accounts a tax-advantaged plan lists, so a house or a car is never offered for linking while
 * one linked earlier can still be unlinked
 */
import { expect, it } from 'vitest'
import { getBindableAccounts } from '@/pages/settings/components/tax-advantaged/tax-advantaged-categories-section/hooks/useAccountLinks'
import { createAccount } from '@tests/components/transactions/transaction-modal/utils/fixtures'

it("lists asset accounts in the plan's currency, and a property only while linked to that plan", () => {
  const accounts = [
    createAccount({ id: 'savings', account_type: 'savings' }),
    createAccount({ id: 'us-savings', account_type: 'savings', currency: 'USD' }),
    createAccount({ id: 'card', account_type: 'credit_card', account_kind: 'revolving' }),
    createAccount({ id: 'house', account_type: 'property' }),
    createAccount({ id: 'linked-house', account_type: 'property', tax_advantaged_category_id: 'tfsa' }),
    createAccount({ id: 'other-car', account_type: 'vehicle', tax_advantaged_category_id: 'rrsp' }),
  ]

  expect(getBindableAccounts(accounts, { id: 'tfsa', currency: 'CAD' }).map(({ id }) => id)).toEqual([
    'savings',
    'linked-house',
  ])
})
