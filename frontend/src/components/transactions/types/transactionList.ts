import type { AccountsOverview } from '@/api/accounts'
import type { Transaction } from '@/api/transactions'

export interface TransactionListFilters {
  // Multi-value filters keep a transaction when its field matches any selected value
  account_id?: string[]
  category_id?: string[]
  merchant_id?: string[]
  tag_id?: string[]
  // ``all`` requires every selected tag, ``any`` requires at least one
  tag_match?: 'all' | 'any'
  // Single transaction currency the list and the amount range are scoped to
  currency?: string
  // Amount bounds in ``amount_currency`` minor units, matched as a magnitude
  min_amount?: number
  max_amount?: number
  amount_currency?: string
  from_date?: string
  to_date?: string
}

export interface TransactionListAccount {
  id: string
  name?: string
  currency?: string
  institution?: AccountsOverview['institution']
  can_write: boolean
  is_archived?: boolean

  // A property or vehicle account takes no transactions moved or imported into it
  account_type: AccountsOverview['account_type']

  // Why the account's currency keeps its transactions read-only, when it does
  read_only_reason?: string | null

  // Read by bulk delete, which leaves group accounts out. Required, so a list account built without it
  // cannot pass for a personal one
  group_id: string | null
}

/**
 * Narrows a loaded account to the fields the transaction list reads
 *
 * Both pages showing the list need the whole set, not only the accounts on screen, because a
 * transfer's counterparty account is often one the current view is not showing
 */
export function toTransactionListAccount(account: AccountsOverview): TransactionListAccount {
  return {
    id: account.id,
    name: account.name,
    currency: account.currency,
    institution: account.institution,
    can_write: account.can_write,
    is_archived: account.is_archived,
    account_type: account.account_type,
    read_only_reason: account.read_only_reason,
    group_id: account.group_id,
  }
}

export interface TransactionDateGroup {
  dateLabel: string
  transactions: Transaction[]
}
