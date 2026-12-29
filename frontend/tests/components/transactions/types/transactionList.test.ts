/**
 * Tests the narrowing that hands an account to the transaction list, which is what the list reads
 * to decide whether the account can take new transactions and whether an import may be written to it
 */
import { describe, expect, it } from 'vitest'
import type { AccountsOverview } from '@/api/accounts'
import { toTransactionListAccount } from '@/components/transactions/types/transactionList'

/**
 * Creates an account overview, carrying only the fields this narrowing reads
 */
function createAccount(overrides: Partial<AccountsOverview> = {}): AccountsOverview {
  return {
    id: 'acct-1',
    owner_id: null,
    group_id: null,
    account_kind: 'asset',
    account_type: 'checking',
    tax_advantaged_category_id: null,
    name: 'Everyday Chequing',
    institution: null,
    currency: 'CAD',
    current_balance: 0,
    base_currency_current_balance: 0,
    current_balance_fx_status: { state: 'complete', missing_pairs: [] },
    credit_limit: null,
    can_write: true,
    is_archived: false,
    ...overrides,
  }
}

describe('the account the transaction list is handed', () => {
  it('carries the fields the list renders and answers with', () => {
    expect(toTransactionListAccount(createAccount())).toEqual({
      id: 'acct-1',
      name: 'Everyday Chequing',
      currency: 'CAD',
      institution: null,
      can_write: true,
      is_archived: false,
      account_type: 'checking',
      group_id: null,
    })
  })

  it('carries the archived state through', () => {
    expect(toTransactionListAccount(createAccount({ is_archived: true })).is_archived).toBe(true)
  })

  // Bulk delete reads it to leave group accounts out, so a mapping that dropped it would let them through
  it('carries the group an account belongs to', () => {
    expect(toTransactionListAccount(createAccount({ group_id: 'household' })).group_id).toBe('household')
  })

  it('preserves both write capability values', () => {
    expect(toTransactionListAccount(createAccount({ can_write: true })).can_write).toBe(true)
    expect(toTransactionListAccount(createAccount({ can_write: false })).can_write).toBe(false)
  })
})
