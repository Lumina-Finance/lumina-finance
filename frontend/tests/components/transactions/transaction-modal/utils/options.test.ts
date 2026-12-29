/**
 * Tests the account dropdowns, so a property or vehicle is never offered where a transaction would be
 * written to it, and which accounts a transfer can name cannot drift from the account holding it,
 * whether the pair checkbox is ticked, and which accounts are archived
 */
import { describe, expect, it } from 'vitest'
import { OUTSIDE_ACCOUNT_VALUE } from '@/utils/transfers'
import {
  buildAccountOptions,
  buildCounterpartyAccountOptions,
} from '@/components/transactions/transaction-modal/utils/options'
import { createAccount } from './fixtures'

const house = createAccount({ id: 'house', name: 'House', account_type: 'property' })
const car = createAccount({ id: 'car', name: 'Car', account_type: 'vehicle' })
const REFUSED = { disabled: true, description: 'Only takes updates to its value' }

describe('account options', () => {
  const chequing = createAccount({ id: 'checking', name: 'Chequing' })

  it('greys out a property and a vehicle with the reason', () => {
    expect(buildAccountOptions([chequing, house, car], false, 'CAD')).toEqual([
      { value: 'checking', label: 'Chequing' },
      { value: 'house', label: 'House', ...REFUSED },
      { value: 'car', label: 'Car', ...REFUSED },
    ])
  })

  it("keeps a value change's own account choosable while it is edited", () => {
    expect(buildAccountOptions([chequing, house, car], true, 'CAD', 'house')).toEqual([
      { value: 'checking', label: 'Chequing' },
      { value: 'house', label: 'House' },
      { value: 'car', label: 'Car', ...REFUSED },
    ])
  })
})

describe('counterparty-account options', () => {
  const accounts = [
    createAccount({ id: 'checking', name: 'Chequing' }),
    createAccount({ id: 'savings', name: 'Savings' }),
  ]

  it('offers the outside entry first and leaves out the account holding the transfer', () => {
    const options = buildCounterpartyAccountOptions(accounts, 'checking', false)

    expect(options.map((option) => option.value)).toEqual([OUTSIDE_ACCOUNT_VALUE, 'savings'])
  })

  it('drops the outside entry once the pair checkbox is ticked, since a transaction is written there', () => {
    const options = buildCounterpartyAccountOptions(accounts, 'checking', true)

    expect(options.map((option) => option.value)).toEqual(['savings'])
  })

  it('offers no way back to unanswered, since every edit has to answer', () => {
    const options = buildCounterpartyAccountOptions(accounts, 'checking', false)

    expect(options.some((option) => option.value === '')).toBe(false)
  })

  it('leaves out an archived account, which takes no new transactions anywhere else either', () => {
    const withArchived = [...accounts, createAccount({ id: 'old-tfsa', name: 'Old TFSA', is_archived: true })]

    const options = buildCounterpartyAccountOptions(withArchived, 'checking', false)

    expect(options.map((option) => option.value)).toEqual([OUTSIDE_ACCOUNT_VALUE, 'savings'])
  })

  it('leaves it out with the pair checkbox ticked as well', () => {
    const withArchived = [...accounts, createAccount({ id: 'old-tfsa', name: 'Old TFSA', is_archived: true })]

    const options = buildCounterpartyAccountOptions(withArchived, 'checking', true)

    expect(options.map((option) => option.value)).toEqual(['savings'])
  })

  // A car bought by transfer still names the car as where the money went
  it('greys out a vehicle only once the pair checkbox is ticked', () => {
    expect(buildCounterpartyAccountOptions([...accounts, car], 'checking', true)).toEqual([
      { value: 'savings', label: 'Savings' },
      { value: 'car', label: 'Car', ...REFUSED },
    ])
    expect(buildCounterpartyAccountOptions([...accounts, car], 'checking', false)).toContainEqual({
      value: 'car',
      label: 'Car',
    })
  })

  // The checkbox writes the matching transaction to the chosen account, and a read-only account takes none.
  // Naming one without the checkbox only records where the money went
  it('leaves out a read-only account once the pair checkbox is ticked, and keeps it as a plain reference', () => {
    const withReadOnly = [
      ...accounts,
      createAccount({ id: 'us-chequing', name: 'US Chequing', read_only_reason: 'Records in USD are read-only' }),
    ]

    expect(buildCounterpartyAccountOptions(withReadOnly, 'checking', true).map((option) => option.value)).toEqual([
      'savings',
    ])
    expect(buildCounterpartyAccountOptions(withReadOnly, 'checking', false).map((option) => option.value)).toEqual([
      OUTSIDE_ACCOUNT_VALUE,
      'savings',
      'us-chequing',
    ])
  })
})
