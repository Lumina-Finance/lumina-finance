import type { FxStatus } from '@/api/shared/fx'
import type { Institution } from '@/api/institutions/types'

/**
 * Splits liabilities into revolving balances and amortizing debt because cash-flow treatment differs
 */
export type AccountKind = 'asset' | 'revolving' | 'amortizing'

export type AccountType =
  | 'checking'
  | 'savings'
  | 'term_deposit'
  | 'cash'
  | 'investment'
  | 'property'
  | 'vehicle'
  | 'credit_card'
  | 'line_of_credit'
  | 'heloc'
  | 'loan'
  | 'mortgage'

/**
 * Mirrors backend AccountsOverview for account lists and selectors
 */
export interface AccountsOverview {
  id: string
  owner_id: string | null
  group_id: string | null
  account_kind: AccountKind
  account_type: AccountType
  tax_advantaged_category_id: string | null
  name: string
  institution: Institution | null
  currency: string

  /**
   * Current balance in currency minor units
   */
  current_balance: number
  base_currency_current_balance: number | null
  current_balance_fx_status: FxStatus

  /**
   * Credit limit in currency minor units when the account is revolving credit
   */
  credit_limit: number | null
  can_write: boolean
  is_archived: boolean

  /** The installed check's sentence while the account's currency keeps it read-only, or null. Left out, the account can change */
  read_only_reason?: string | null
}

/**
 * Characters an account's notes may hold, matching the backend column
 */
export const ACCOUNT_NOTES_MAX_LENGTH = 2000

/**
 * The refusal both account forms show on the Notes field past the limit
 */
export const ACCOUNT_NOTES_TOO_LONG_MESSAGE = `Notes must be ${ACCOUNT_NOTES_MAX_LENGTH} characters or less.`

/**
 * Mirrors the backend account-kind mapping so forms do not expose a separate kind selector
 */
export const ACCOUNT_KIND_BY_TYPE: Record<AccountType, AccountKind> = {
  checking: 'asset',
  savings: 'asset',
  term_deposit: 'asset',
  cash: 'asset',
  investment: 'asset',
  property: 'asset',
  vehicle: 'asset',
  credit_card: 'revolving',
  line_of_credit: 'revolving',
  heloc: 'revolving',
  loan: 'amortizing',
  mortgage: 'amortizing',
}

/**
 * End-of-day balance record maintained by the backend only for days with activity
 */
export interface AccountBalanceSnapshot {
  account_id: string
  balance: number

  /**
   * ISO date in YYYY-MM-DD form
   */
  dt: string
}

/**
 * Full account shape returned by account detail, create, and update endpoints
 */
export interface Account extends AccountsOverview {
  notes: string | null
  created_at: string
  /** Whether a transaction is dated after the viewer's today, which blocks archiving until it is moved or deleted */
  has_transactions_after_today: boolean
}

export interface CreateAccountPayload {
  account_kind: AccountKind
  account_type: AccountType
  tax_advantaged_category_id: string | null
  name: string
  institution_id: string | null
  currency: string
  credit_limit: number | null
  notes: string | null
  is_archived: boolean
}

export type RecordStartingBalancePayload = {
  /** Minor units as the user states the balance, so a liability's is the amount owed. The backend saves it negated */
  amount: number
}

export interface UpdateAccountPayload {
  tax_advantaged_category_id?: string | null
  name?: string
  institution_id?: string | null
  credit_limit?: number | null
  notes?: string | null
  is_archived?: boolean
}

export type SnapshotGranularity = 'day' | 'week' | 'month' | 'quarter'

export interface AccountSnapshotRange {
  fromDate?: string
  toDate?: string
  granularity?: SnapshotGranularity
  includeAnchor?: boolean
}

/**
 * Calendar period for the backend-defined account spending window
 */
export type SpendingRange = 'WTD' | 'MTD' | 'QTD' | 'YTD'

export interface AccountTopCategory {
  category_id: string
  name: string
  total: number
}

export interface AccountTopMerchant {
  merchant_id: string
  name: string
  total: number
}

/**
 * Top category and merchant spend for a single account over a calendar range
 */
export interface AccountSpendingBreakdown {
  range: SpendingRange
  top_categories: AccountTopCategory[]
  top_merchants: AccountTopMerchant[]

  /** Spending across every category the card lists, hidden ones included */
  categories_total_spend: number

  /** Spending across every merchant the card lists, which excludes spending carrying no merchant */
  merchants_total_spend: number
  other_categories_count: number
  other_merchants_count: number
}

/**
 * Monthly income and expense totals for one account
 */
export interface AccountMonthlyCashFlow {
  month: string
  income: number
  expenses: number
}
