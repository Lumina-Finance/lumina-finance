import type { AuthenticationResponseJSON } from '@simplewebauthn/browser'
import type { ImportRulesMode, User } from '@/api/auth/types'
import type { FxStatus } from '@/api/shared/fx'
import type { StepUpPayload } from '@/api/two-factor/types'
import type { DateFormatSetting } from '@/utils/dateFormat'

/**
 * Editable profile fields for the current user
 */
export interface UpdateProfilePayload {
  first_name?: string
  last_name?: string | null
  tz?: string
  /** ISO 4217 code of the currency every converted figure is shown in */
  base_currency?: string
  date_format?: DateFormatSetting
  import_rules_mode?: ImportRulesMode
  import_rules_either_direction?: boolean
  bank_sync_time?: string
}

/**
 * Current and replacement passwords for a password change, with the second factor required when one
 * is active
 */
export interface ChangePasswordPayload {
  current_password: string
  new_password: string
  /** Current TOTP code, used when stepping up by authenticator, recovery codes are not accepted */
  code?: string
  /** Passkey assertion, used when stepping up by passkey, taking priority over a code */
  passkey?: AuthenticationResponseJSON
}

/**
 * The address an account asks to move to, with the step-up an account that has a password sends. A
 * passwordless account omits the step-up and relies on the proof cookie a fresh provider reauth armed
 */
export interface RequestEmailChangePayload {
  new_email: string
  step_up?: StepUpPayload
}

/**
 * What GET /me answers. Sign-in and renewal responses carry a User without the sentence, so the
 * sentence is read only through the profile query and never held on the signed-in user
 */
export type UserProfile = User & {
  /** The sentence the server gives when it refuses records in a currency other than base_currency, null while it allows them */
  foreign_currencies_refusal: string | null
  /** Set while the user may only read their data, null while they may change it */
  read_only: ReadOnlyNotice | null
}

/** Why the user may only read their data, in the server's own words, with an optional link */
export type ReadOnlyNotice = {
  /** The notice's first line, naming what put the data in read only */
  title: string
  reason: string
  /** The link's label and its http or https address, both null when there is no link */
  link_label: string | null
  link_url: string | null
}

/** What a confirmed profile deletion answers with. The due time is null when the profile is deleted at once */
export interface ProfileDeletionResult {
  deletion_due_at: string | null
}

export interface CacheScopeStatus {
  changed_at: string | null
  last_change_from_current_session: boolean
}

export interface CacheStatus {
  changed_at: string | null
  current_date: string
  calculation_date_token: string
  /** A short digest of the sentence the server gives when it refuses other currencies, null while it allows them */
  foreign_currencies_token: string | null
  /** A short digest of why the user may only read their data, null while they may change it */
  read_only_token: string | null
  next_calculation_boundary_at: string
  personal: CacheScopeStatus
  groups: Record<string, CacheScopeStatus>
  /** When data every user shares last changed, null until the first change */
  shared_changed_at: string | null
  /** The release the server runs */
  server_version: string
}

export interface RatesStatus {
  /** Digest of the recent exchange rates behind the user's converted figures, null when they can't be read now */
  digest: string | null
}

/** A feature the server grants a user or not, as the server names it */
export type GrantableFeature = 'bank_sync' | 'insights' | 'foreign_currencies'

/** The features the signed-in user is granted */
export type FeatureGrants = {
  features: GrantableFeature[]
}

export interface RunwayThresholdsResponse {
  risky_below_months: number
  healthy_at_months: number
}

// Frontend-normalized runway thresholds, in months, snapped to half-month steps with the healthy
// threshold always kept at least two months above the risky one
export type RunwayThresholds = {
  riskyBelowMonths: number
  healthyAtMonths: number
}

export interface RunwaySettingsResponse {
  account_ids: string[]
  archived_account_ids: string[]
  thresholds: RunwayThresholdsResponse
}

export interface RunwaySettingsPayload {
  account_ids: string[]
  thresholds: RunwayThresholdsResponse
}

export interface RunwaySettings {
  accountIds: string[]
  archivedAccountIds: string[]
  thresholds: RunwayThresholds
}

export interface RunwaySettingsUpdate {
  accountIds: string[]
  thresholds: RunwayThresholds
}

export interface RunwayAccountBalance {
  account_id: string
  balance: number
}

export interface RunwayResultResponse {
  months: number | null
  reason: 'no_accounts' | 'insufficient_history' | null
  avg_monthly_expense: number
  months_covered: number
  liquid_balance: number
  account_balances: RunwayAccountBalance[]
  thresholds: RunwayThresholdsResponse
  fx_status: FxStatus

  // Whether expenses in another currency were left out of the history because converting them is refused
  expenses_withheld?: boolean
}

/**
 * The days a full data export keeps, as "YYYY-MM-DD" with both included. A day left out leaves that end open,
 * so an empty range is all time
 */
export type DataExportRange = { from?: string; to?: string }

/**
 * The first and last day an export of all time covers as "YYYY-MM-DD": the user's dated rows, or from the day the
 * profile was created to today when no row sits on a day
 */
export type DataExportDays = { first: string; last: string }

/**
 * Frontend runway result with normalized threshold field names
 */
export interface RunwayResult {
  months: number | null
  reason: 'no_accounts' | 'insufficient_history' | null
  avg_monthly_expense: number
  months_covered: number
  liquid_balance: number
  account_balances: RunwayAccountBalance[]
  thresholds: RunwayThresholds
  fx_status: FxStatus
  expenses_withheld?: boolean
}
