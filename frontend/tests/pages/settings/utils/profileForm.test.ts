/**
 * Guards the reason a blank first name gives on the profile pane's Save, the base currency choices, and
 * where a refused base currency is said
 *
 * These tests catch a refused base currency staying on its field after the person picks another one,
 * and another failure being shown on the base currency field instead of beside Save
 */
import { describe, expect, it } from 'vitest'
import { buildApiError } from '@/api/auth'
import type { Currency } from '@/api/currency'
import {
  buildBaseCurrencyOptions,
  getBaseCurrencyRefusal,
  getProfileSaveBlockedReason,
} from '@/pages/settings/utils/profileForm'

const REFUSAL = "This change wasn't saved. Your data is read-only"

const currencies: Currency[] = [
  { id: 'CAD', name: 'Canadian Dollar', symbol: '$', minor_unit_exponent: 2 },
  { id: 'USD', name: 'US Dollar', symbol: '$', minor_unit_exponent: 2 },
]

describe('getProfileSaveBlockedReason', () => {
  it('names the first name when it is blank', () => {
    expect(getProfileSaveBlockedReason(false)).toBe('Enter your first name to save')
  })

  it('gives no reason once the first name is filled in', () => {
    expect(getProfileSaveBlockedReason(true)).toBeUndefined()
  })
})

describe('getBaseCurrencyRefusal', () => {
  const refused = buildApiError(403, { detail: REFUSAL })

  it("gives the server's sentence while the field still shows the currency it refused", () => {
    expect(getBaseCurrencyRefusal(refused, { base_currency: 'USD' }, 'USD')).toBe(REFUSAL)
  })

  it('clears once the person picks another currency or discards the change', () => {
    expect(getBaseCurrencyRefusal(refused, { base_currency: 'USD' }, 'EUR')).toBeNull()
    expect(getBaseCurrencyRefusal(refused, { base_currency: 'USD' }, 'CAD')).toBeNull()
  })

  it('leaves a refusal of a save that kept the base currency to the pane', () => {
    expect(getBaseCurrencyRefusal(refused, { tz: 'Asia/Tokyo' }, 'CAD')).toBeNull()
  })

  it('leaves a failure that is not a refusal to the pane', () => {
    expect(getBaseCurrencyRefusal(buildApiError(500, {}), { base_currency: 'USD' }, 'USD')).toBeNull()
    expect(getBaseCurrencyRefusal(null, { base_currency: 'USD' }, 'USD')).toBeNull()
  })
})

describe('buildBaseCurrencyOptions', () => {
  it('offers every currency by its code, name and symbol', () => {
    expect(buildBaseCurrencyOptions(currencies, 'CAD')).toEqual([
      { value: 'CAD', label: 'CAD · Canadian Dollar (CA$)' },
      { value: 'USD', label: 'USD · US Dollar ($)' },
    ])
  })

  it('keeps the chosen currency by its code until the list arrives', () => {
    expect(buildBaseCurrencyOptions([], 'CAD')).toEqual([{ value: 'CAD', label: 'CAD' }])
  })
})
