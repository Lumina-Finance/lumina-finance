/**
 * Tests the account list filters so the options offered, the rows kept and the search cannot drift
 * from the accounts they are derived from
 */
import { describe, expect, it } from 'vitest'
import {
  getActiveFilters,
  getFilteredRows,
  getInstitutionOptions,
  getKindOptions,
  getTypeOptions,
} from '@/pages/accounts/utils/filters'
import { getShownInstitutions } from '@/pages/accounts/utils/shownInstitutions'
import type { AccountsOverview } from '@/api/accounts'
import { createAccount, createInstitution } from './fixtures'

/**
 * Names each account's institution as the page does, from the accounts and the banks they are linked to
 */
function shownOf(rows: AccountsOverview[], bankNames: ReadonlyMap<string, string> = new Map()) {
  return getShownInstitutions(rows, bankNames)
}

describe('filter helpers', () => {
  it('removes empty filters before filtering accounts', () => {
    expect(
      getActiveFilters({
        institution_id: [],
        account_kind: ['asset'],
        account_type: undefined,
      }),
    ).toEqual({ account_kind: ['asset'] })
  })

  it('derives sorted and present-only filter options', () => {
    const rows = [
      createAccount({
        id: 'checking',
        account_kind: 'asset',
        account_type: 'checking',
        institution: createInstitution('z', 'Zeta Bank'),
      }),
      createAccount({
        id: 'card',
        account_kind: 'revolving',
        account_type: 'credit_card',
        institution: createInstitution('a', 'Alpha Bank'),
      }),
      createAccount({
        id: 'cash',
        account_kind: 'asset',
        account_type: 'cash',
        institution: createInstitution('z', 'Zeta Bank'),
      }),
    ]

    expect(getInstitutionOptions(rows, shownOf(rows)).map((option) => option.label)).toEqual([
      'Alpha Bank',
      'Zeta Bank',
    ])
    expect(getKindOptions(rows).map((option) => option.value)).toEqual(['asset', 'revolving'])
    expect(getTypeOptions(rows).map((option) => option.value)).toEqual(['checking', 'cash', 'credit_card'])
  })

  it('applies institution, kind, and type filters together', () => {
    const rows = [
      createAccount({
        id: 'checking',
        account_kind: 'asset',
        account_type: 'checking',
        institution: createInstitution('bank', 'Bank'),
      }),
      createAccount({
        id: 'card',
        account_kind: 'revolving',
        account_type: 'credit_card',
        institution: createInstitution('bank', 'Bank'),
      }),
      createAccount({
        id: 'cash',
        account_kind: 'asset',
        account_type: 'cash',
        institution: null,
      }),
    ]

    expect(
      getFilteredRows(
        rows,
        {
          institution_id: ['bank'],
          account_kind: ['asset'],
          account_type: ['checking'],
        },
        '',
        shownOf(rows),
      ).map((account) => account.id),
    ).toEqual(['checking'])
  })

  it('keeps accounts matching any selected value within a facet', () => {
    const rows = [
      createAccount({ id: 'checking', account_type: 'checking' }),
      createAccount({ id: 'cash', account_type: 'cash' }),
      createAccount({ id: 'savings', account_type: 'savings' }),
    ]

    expect(
      getFilteredRows(rows, { account_type: ['checking', 'cash'] }, '', shownOf(rows)).map((account) => account.id),
    ).toEqual(['checking', 'cash'])
  })

  it('narrows accounts by search across name and institution, ignoring case', () => {
    const rows = [
      createAccount({ id: 'everyday', name: 'Everyday Chequing', institution: createInstitution('td', 'TD') }),
      createAccount({ id: 'rainy', name: 'Rainy Day', institution: createInstitution('rbc', 'RBC') }),
    ]

    expect(getFilteredRows(rows, {}, 'everyday', shownOf(rows)).map((account) => account.id)).toEqual(['everyday'])
    expect(getFilteredRows(rows, {}, 'rbc', shownOf(rows)).map((account) => account.id)).toEqual(['rainy'])
  })
})

describe('filters over accounts linked to a bank', () => {
  // Everyday names no institution and is linked to Harbour Bank, Savings chose Harbour Bank, and
  // Travel is linked to a bank no account chose
  const harbour = createInstitution('harbour', 'Harbour Bank')
  const rows = [
    createAccount({ id: 'everyday', name: 'Everyday' }),
    createAccount({ id: 'savings', name: 'Savings', institution: harbour }),
    createAccount({ id: 'travel', name: 'Travel' }),
    createAccount({ id: 'cash', name: 'Cash' }),
  ]
  const shown = shownOf(
    rows,
    new Map([
      ['everyday', 'Harbour Bank'],
      ['travel', 'Coastal Savings'],
    ]),
  )

  it('offers a bank named only by a link apart from a chosen institution of the same name', () => {
    expect(getInstitutionOptions(rows, shown).map(({ label, value }) => ({ label, value }))).toEqual([
      { label: 'Coastal Savings', value: 'linked-bank:coastal savings' },
      { label: 'Harbour Bank', value: 'linked-bank:harbour bank' },
      { label: 'Harbour Bank', value: 'harbour' },
    ])
  })

  it('keeps a linked account under its own bank’s filter and finds it by its bank’s name', () => {
    expect(
      getFilteredRows(rows, { institution_id: ['linked-bank:harbour bank'] }, '', shown).map((account) => account.id),
    ).toEqual(['everyday'])
    expect(getFilteredRows(rows, { institution_id: ['harbour'] }, '', shown).map((account) => account.id)).toEqual([
      'savings',
    ])
    expect(getFilteredRows(rows, {}, 'coastal', shown).map((account) => account.id)).toEqual(['travel'])
  })
})
