/**
 * Tests the currency choices sign-up, a new account and the profile's base currency offer, so each
 * currency reads the same in all three
 */
import { describe, expect, it } from 'vitest'
import type { Currency } from '@/api/currency'
import { buildCurrencyOptions } from '@/utils/currencyOptions'

const currencies: Currency[] = [
  { id: 'CAD', name: 'Canadian Dollar', symbol: '$', minor_unit_exponent: 2 },
  { id: 'USD', name: 'US Dollar', symbol: '$', minor_unit_exponent: 2 },
]

describe('currency choices', () => {
  it('names each currency by its code, name and symbol, keeping the order the server gave', () => {
    expect(buildCurrencyOptions(currencies)).toEqual([
      { value: 'CAD', label: 'CAD · Canadian Dollar (CA$)' },
      { value: 'USD', label: 'USD · US Dollar ($)' },
    ])
  })
})
