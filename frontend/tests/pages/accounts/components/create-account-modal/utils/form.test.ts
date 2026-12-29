/**
 * Tests the create-account form, so the fields it clears when a dependent one changes, the errors it
 * raises and the minor-unit payload it builds cannot drift from the account type chosen
 */
import { describe, expect, it } from 'vitest'
import type { Currency } from '@/api/currency'
import {
  buildCreateAccountPayload,
  buildCreateAccountViewModel,
  buildInitialCreateAccountForm,
  getNextCreateAccountForm,
  validateCreateAccountForm,
} from '@/pages/accounts/components/create-account-modal/utils/form'

const currencies: Currency[] = [
  { id: 'CAD', name: 'Canadian Dollar', symbol: '$', minor_unit_exponent: 2 },
  { id: 'JPY', name: 'Japanese Yen', symbol: '¥', minor_unit_exponent: 0 },
]

describe('create account form helpers', () => {
  it('seeds the base currency and clears dependent fields when account type or currency changes', () => {
    const baseForm = {
      ...buildInitialCreateAccountForm('CAD'),
      account_type: 'checking' as const,
      tax_advantaged_category_id: 'tfsa',
      credit_limit: '1000',
    }

    expect(buildInitialCreateAccountForm('CAD')).toMatchObject({ currency: 'CAD' })
    expect(getNextCreateAccountForm(baseForm, 'account_type', 'loan')).toMatchObject({
      account_type: 'loan',
      credit_limit: '',
      tax_advantaged_category_id: '',
    })
    expect(getNextCreateAccountForm(baseForm, 'currency', 'JPY')).toMatchObject({
      currency: 'JPY',
      tax_advantaged_category_id: '',
    })
  })

  it.each(['property', 'vehicle'] as const)('offers no tax-advantaged plan to a %s', (accountType) => {
    const checking = {
      ...buildInitialCreateAccountForm('CAD'),
      account_type: 'checking' as const,
      tax_advantaged_category_id: 'tfsa',
    }
    const next = getNextCreateAccountForm(checking, 'account_type', accountType)

    expect(buildCreateAccountViewModel(checking, currencies).conditionalAccountField).toBe('tax-plan')
    expect(next.tax_advantaged_category_id).toBe('')
    expect(buildCreateAccountViewModel(next, currencies).conditionalAccountField).toBeNull()
  })

  it('validates required fields and money inputs before payload construction', () => {
    expect(
      validateCreateAccountForm({
        ...buildInitialCreateAccountForm(null),
        credit_limit: '-1',
      }),
    ).toEqual({
      account_type: 'Select an account type',
      name: 'Name is required',
      currency: 'Select a currency',
      credit_limit: 'Must be a positive number',
    })
  })

  it('derives conditional fields and builds minor-unit payloads for liabilities', () => {
    const form = {
      ...buildInitialCreateAccountForm('CAD'),
      account_type: 'credit_card' as const,
      name: 'Rewards Card',
      institution_id: 'td',
      credit_limit: '10000.50',
    }

    expect(buildCreateAccountViewModel(form, currencies)).toMatchObject({
      conditionalAccountField: 'credit-limit',
      isRevolving: true,
      selectedAccountTypeLabel: 'Credit card',
      selectedCurrencySymbol: 'CA$',
    })
    expect(buildCreateAccountPayload(form, currencies)).toEqual({
      account_kind: 'revolving',
      account_type: 'credit_card',
      tax_advantaged_category_id: null,
      name: 'Rewards Card',
      institution_id: 'td',
      currency: 'CAD',
      credit_limit: 1000050,
      notes: null,
      is_archived: false,
    })
  })

  it('sends trimmed notes and refuses notes past the limit', () => {
    const form = {
      ...buildInitialCreateAccountForm('CAD'),
      account_type: 'checking' as const,
      name: 'Chequing',
    }

    expect(buildCreateAccountPayload({ ...form, notes: '  Customer 42  ' }, currencies).notes).toBe('Customer 42')
    expect(validateCreateAccountForm({ ...form, notes: 'x'.repeat(2000) })).toEqual({})
    expect(validateCreateAccountForm({ ...form, notes: 'x'.repeat(2001) })).toEqual({
      notes: 'Notes must be 2000 characters or less.',
    })
  })
})
