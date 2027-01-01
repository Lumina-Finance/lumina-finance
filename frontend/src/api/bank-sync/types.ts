import type { AccountType } from '@/api/accounts/types'
import type { TransactionPartPayload, TransferCounterpartyScope } from '@/api/transactions/types'

/** A provider's id, the name of its folder on the server. A connection keeps it after its provider is removed */
export type BankProviderId = string

/**
 * Where a provider is connected: once in settings when one credential reaches every bank account the
 * user holds there, or inside an account's link flow when it authorizes one institution at a time
 */
export type BankProviderConnectsFrom = 'settings' | 'account'

/**
 * One field of a provider's connect form. Its value is a secret the server never shows back
 */
export type CredentialField = {
  /** The name its value is sent under, in the claim's credentials */
  key: string

  /** What the provider calls it, such as "Setup token" */
  label: string
  placeholder: string

  /** The most characters the server accepts for it */
  max_length: number

  /**
   * The extension of the file the provider hands out holding the value, such as ".pem". The field is
   * then masked and takes that file dropped onto it. Null, or absent from an older server, for text only
   */
  file_extension?: string | null

  /**
   * Whether the field shows dots in place of the value as it is typed. False only for a plain detail the
   * user needs to read back, such as a bank's country. An older server sends no flag, and the form then masks every field
   */
  masked?: boolean
}

/**
 * A provider adapter the deployment has enabled
 */
export type BankProvider = {
  id: BankProviderId
  name: string

  /** The site where the user manages the provider's bank logins and creates its credential */
  site: string

  /** One sentence on what connecting it reaches, shown where the user chooses a provider */
  description: string

  /** Whether the provider shows a Beta pill where the user chooses one */
  in_beta: boolean

  /**
   * The fields the user fills in to connect, in order. The connect form draws whatever is listed. A provider
   * that needs only the sign-in at the bank lists none
   */
  credential_fields: CredentialField[]

  /** The steps for getting what the fields take, each one sentence */
  connect_steps: string[]
  connects_from: BankProviderConnectsFrom

  /**
   * True when the user finishes connecting by signing in at their bank: the fields start that sign-in
   * and the bank sends the user back to the app. False for a provider whose credential is pasted. The
   * server sends it for every provider, and it is optional here only so older fixtures stay valid. A step
   * may name `{redirect_url}`, the address the bank returns to, to be filled in
   */
  authorizes_at_bank?: boolean

  /**
   * Whether new connections may be made. The server controls this per provider
   *
   * Withdrawing an offer leaves existing connections working: they keep syncing and can still
   * link further accounts, reconnect and disconnect
   */
  offered: boolean

  /** False when the provider cannot say how much history it holds */
  advertises_history: boolean

  /**
   * How many institutions the user may link through this provider across all their connections, or
   * null for no limit. The provider itself may still limit what it allows
   */
  institution_limit: number | null

  /** Institutions with a bank account linked through this provider, each counted once toward the limit */
  institutions_in_use: string[]
}

export type BankProvidersResponse = {
  /** The single "may this user link bank accounts" check. Every linking request also makes it */
  may_link: boolean

  /** The types of account a bank account can be linked to. An account of any other type is held off with a reason */
  linkable_account_types: AccountType[]

  /**
   * True while the account needs two-factor sign-in before it may use bank sync. Providers are still
   * listed, and an account with connections has its bank sync paused until an authenticator or passkey
   * is set up
   */
  two_factor_required: boolean

  /**
   * False when the sync worker has not checked in for 15 minutes, so nothing would run a new import or
   * sync. Adding a connection and linking are refused with a reason until it is back
   */
  sync_running: boolean

  /** Whether any item waits for the user's review, from a bank or an imported file */
  has_waiting_items: boolean
  providers: BankProvider[]
}

/**
 * Rolling 24-hour request count for one provider connection
 */
export type BankRequestBudget = {
  /** Null once the provider is no longer available on this server, when nothing is sent */
  limit: number | null
  used: number

  /** ISO timestamp when the oldest counted request leaves the window, null while requests remain */
  available_again_at: string | null

  /** Whether the provider's word that its quota is spent, rather than the connection's own limit, holds the next request back */
  held_by_provider: boolean
}

export type BankConnectionStatus = 'active' | 'credential_rejected'

/**
 * One stored provider credential, owned by the user and shared by every account linked through it
 */
export type BankConnection = {
  id: string
  provider: BankProviderId

  /** The provider's name, kept once it is removed, and the site where its bank logins are managed, null once it is removed */
  provider_name: string
  provider_site: string | null

  /** False once the provider is no longer available on this server, when the connection syncs nothing */
  provider_available: boolean

  /** The user's own name for the connection, shown in place of the provider's name when set */
  nickname: string | null

  /** Where the credential points, shown so the user can tell connections apart */
  server_label: string
  created_at: string
  status: BankConnectionStatus

  /** The bank accounts the credential last returned, kept while a rejected credential waits for a reconnect */
  accounts: ConnectionBankAccount[]

  /** The links through it that stopped syncing until the user chooses each one's bank account again */
  choose_again_links: ChooseAgainLink[]

  /**
   * True while the connection's bank accounts are waiting on a listing still to run, such as after a
   * claim or reconnect whose own listing failed. `accounts` fills in when it finishes
   */
  discovery_pending: boolean
  request_budget: BankRequestBudget
}

/**
 * A bank account a connection returns, as the connection lists it outside any one account
 */
export type ConnectionBankAccount = {
  external_id: string
  name: string
  institution_name: string

  /** ISO 4217 code, or the provider's own currency exactly as sent */
  currency: string

  /** True for a provider-specific currency. No account can link to it */
  custom_currency: boolean
  linked_account_id: string | null

  /** The account made from it without a link, for a type bank sync doesn't take, while that account exists */
  set_up_account_id: string | null

  /**
   * The accounts this bank account may be linked to: personally owned, not archived, writable,
   * in the same currency and not already linked. Empty for a custom currency
   */
  eligible_account_ids: string[]

  /**
   * True while the account linked to it through this connection waits on the user signing in to its
   * bank again at the provider. Never set on a rejected connection, since that needs reconnecting first
   */
  signin_needed: boolean

  /**
   * What the provider said about that bank login, quoted under its name. Null where it sent no message,
   * and unless signin_needed is set
   */
  signin_needed_message: string | null
}

/**
 * A link whose bank account the provider no longer lists as before, waiting for the user to choose it again
 */
export type ChooseAgainLink = {
  account_id: string

  /** The bank account's name as it was when the provider last listed it as before */
  external_account_name: string
}

export type UnavailableBankAccountReason =
  'account_type' | 'already_linked' | 'currency_mismatch' | 'custom_currency' | 'institution_limit'

/**
 * A bank account a connection returned, described relative to the account being linked
 */
export type DiscoveredBankAccount = {
  external_id: string
  name: string
  institution_name: string

  /** ISO 4217 code, or the provider's own currency exactly as sent */
  currency: string

  /** Provider balance in minor units of the bank account's currency, null when it can't be stored exactly */
  balance: number | null

  /** ISO timestamp the provider gives the balance as of, null when the bank gave no usable balance */
  balance_date: string | null
  linkable: boolean
  unavailable_reason: UnavailableBankAccountReason | null
  unavailable_message: string | null
}

/**
 * The bank accounts a connection returned for the account being linked
 */
export type DiscoveredBankAccounts = {
  /**
   * True while a fresh listing runs. Opening the link flow asks for one when the last one is over
   * an hour old. `accounts` is the previous listing until it finishes
   */
  discovery_pending: boolean
  accounts: DiscoveredBankAccount[]
}

/** How many bank accounts one save may set up, the most the server takes */
export const MAX_SET_UP_ACCOUNTS = 200

/** A bank account no account follows yet, as the table that sets up accounts lists it */
export type SetUpBankAccount = {
  external_id: string
  name: string
  institution_name: string

  /** ISO 4217 code, or the provider's own currency exactly as sent */
  currency: string

  /** True for a provider-specific currency. No account can take it */
  custom_currency: boolean

  /** In minor units, signed as the bank sent it, null when it gave no usable balance */
  balance: number | null

  /** Why no new account can be made for it, since its currency is one the user can't add, or null */
  create_refusal: string | null

  /** The accounts that could take it */
  eligible_account_ids: string[]
}

/** The bank accounts on a connection that no account follows yet, and the days their import may start on */
export type AccountSetup = {
  bank_accounts: SetUpBankAccount[]

  /** The first and last day the import may start on, as YYYY-MM-DD in the user's profile timezone */
  earliest_start_date: string
  latest_start_date: string

  /**
   * The date of the latest transaction dated today or earlier, by account, for the accounts that could
   * be linked and have one. When it is on or after the start chosen, the account's import starts the day
   * after it instead, or today when it is from today
   */
  latest_transaction_dates: Record<string, string>

  /** The accounts that could be linked and hold the user's own transactions dated after today, days the bank supplies once linked */
  accounts_with_later_transactions: string[]

  /** True while a listing runs, after which the list can change */
  discovery_pending: boolean

  /** False until the provider has listed the connection's bank accounts once */
  discovered: boolean
}

/** What to do with one bank account: link it to an account the user has, or create one for it */
export type SetUpAccountRow = { external_account_id: string } & (
  { account_id: string } | { create: { name: string; account_type: AccountType } }
)

/**
 * The bank accounts to set up in one save, and the day the imports start on. An account with transactions
 * on or after that day starts after its latest one instead
 */
export type SetUpAccountsPayload = {
  connectionId: string
  start_date: string
  accounts: SetUpAccountRow[]
}

/**
 * One account linked through a connection whose balance differs from its bank's, or can't be compared
 * yet. Every amount is in minor units, signed as the ledger keeps it
 */
export type ConnectionBalanceMatch = {
  account_id: string

  /** The bank's balance and when it is as of, null when the bank gave no usable one */
  bank_balance: number | null
  balance_date: string | null

  /** The account's balance at the end of the bank's balance date */
  ledger_balance: number | null

  /** How much approving the items waiting would move it, null when one has an amount that can't be read */
  waiting_amount: number | null

  /** The adjustment offered, never zero, null while blocked_reason says why none is */
  amount: number | null

  /** The day before the import start, the day the adjustment is recorded on, as YYYY-MM-DD */
  adjustment_date: string
  blocked_reason: 'read_only' | 'importing' | 'no_bank_balance' | 'unreadable_amount' | null

  /**
   * True for a credit card whose bank balance is positive, either what is owed or a credit, until the
   * user says which. The amounts read it as a credit
   */
  owed_sign_unanswered: boolean
}

/** The balance matches to record in one save, each named by the amount the user was shown */
export type RecordConnectionBalanceMatchesPayload = {
  connectionId: string
  matches: {
    account_id: string
    offered_amount: number

    /** For a credit card, whether its bank gives what is owed as a positive balance. Left out, the setting stays */
    bank_reports_owed_as_positive?: boolean
  }[]
}

export type ClaimCredentialPayload = {
  provider: BankProviderId

  /** What the user pasted in each of the provider's fields, by its key. The provider exchanges them for lasting access */
  credentials: Record<string, string>

  /** Optional, and blank means none */
  nickname?: string | null
}

/**
 * Starts a sign-in at the bank for a provider that connects that way. The fields are the ones a paste
 * would send. The server sends the user's browser to the bank and keeps them until it returns
 */
export type StartBankAuthorizationPayload = {
  provider: BankProviderId
  credentials: Record<string, string>

  /** Optional, and blank means none. A reconnection keeps its connection's nickname, so it sends none */
  nickname?: string | null

  /** Set to give a rejected connection a new credential in place of adding a connection */
  connection_id?: string

  /** The account whose link flow started this, so the return goes back to it */
  return_account_id?: string
}

/** The bank's own address, where the user signs in */
export type StartBankAuthorizationResult = { url: string }

/** What the bank sent the user back with: the state the sign-in started with, and a code or a refusal */
export type FinishBankAuthorizationPayload = { state: string; code?: string; error?: string }

/**
 * What the bank's return did. A refusal at the bank, or a user who left before approving, is a
 * "cancelled" outcome, with nothing added
 */
export type FinishBankAuthorizationResult = {
  outcome: 'connected' | 'reconnected' | 'cancelled'

  /** The account whose link flow started the sign-in, null for one started from settings */
  return_account_id: string | null
  connection: BankConnection | null
  reconnection: ReconnectConnectionResult | null
}

/**
 * What replacing a rejected credential did to the accounts linked through it
 */
export type ReconnectConnectionResult = {
  connection: BankConnection

  /** Accounts whose bank account came back unchanged and resume syncing */
  resumed_account_ids: string[]

  /** Accounts whose bank account came back under a new identity and must be chosen again */
  choose_again_account_ids: string[]

  /**
   * True when the reconnect couldn't list the connection's bank accounts, so both lists are empty
   * and the accounts are sorted out once a sync lists them
   */
  accounts_pending: boolean
}

/**
 * The permitted import start range for one account and provider
 *
 * Every date is a calendar date in YYYY-MM-DD form, computed in the user's profile timezone
 */
export type BankImportRange = {
  earliest_allowed: string
  latest_allowed: string

  /** The day after the latest ledger transaction dated today or earlier, null for an empty account */
  ledger_floor: string | null
  provider_limit_date: string
  provider_history_months: number

  /** How many of the account's own transactions are dated after today. Once linked, the bank supplies those days */
  later_transactions: number
}

export type LinkBankAccountPayload = {
  account_id: string
  connection_id: string
  external_account_id: string
  start_date: string

  /**
   * The last day to import, left out for today. A day before today imports start_date to it as a
   * date range, and syncing picks up from today
   */
  end_date?: string
}

/** A date range to import into a linked account, both days included, as YYYY-MM-DD */
export type ImportBankRangePayload = {
  accountId: string
  first_day: string
  last_day: string

  /** Whether items dismissed before, dated inside the range, wait for review again */
  restores_dismissed: boolean
}

/** A link's date range import while it runs, its days as YYYY-MM-DD */
export type BankRangeImport = {
  first_day: string
  last_day: string

  /** The first day not fetched yet */
  next_day: string
  restores_dismissed: boolean
}

/**
 * The one state every surface shows for a live link, chosen by the server as the first that applies,
 * in this order: what only the user can fix (reconnect in settings, sign in to the bank at the
 * provider, choose the bank account again, a refused sync that only Sync now starts again), an import fetching or waiting on the request budget, the
 * review pause, the deployment's pause of automatic sync, a sync fetching, the review warning, a retry, and otherwise synced
 */
export type BankSyncState =
  | 'reconnect_needed'
  | 'two_factor_needed'
  | 'bank_signin_needed'
  | 'choose_account'
  | 'sync_stopped'
  | 'importing'
  | 'import_waiting_on_budget'
  | 'paused'
  | 'sync_paused'
  | 'syncing'
  | 'review_warning'
  | 'retrying'
  | 'synced'

export type BankSyncFailure = {
  at: string
  reason: string
}

/**
 * A live link's sync state, with the facts its Sync details and notices word
 */
export type BankSyncStatus = {
  state: BankSyncState

  /** Kept through failed attempts, null until the link first syncs */
  last_success_at: string | null

  /** The last attempt only when it failed, since a successful one is the last success */
  last_failure: BankSyncFailure | null

  /**
   * What the provider said about the bank login while the state is bank_signin_needed, quoted under its
   * name. Null in any other state, and where it sent no message
   */
  signin_needed_message: string | null

  /**
   * When the next sync or retry runs, or for an import waiting on the request budget, when a request
   * frees up for its next part. Null while the link is due at once, as while its import catches up,
   * and after a rejected credential, since that stops its sync until a reconnect. A bank sign-in keeps the
   * daily time the app checks again at
   */
  next_attempt_at: string | null

  /** The next sync is due before the connection's request budget frees a request, so it waits for one */
  waiting_on_budget: boolean

  /**
   * Whether the provider's word that its quota is spent, rather than the connection's own limit over
   * the last 24 hours, holds the connection's next request back
   */
  held_by_provider: boolean

  /**
   * A worker is syncing the link. The state shows it as syncing unless a state outranks it, such as
   * a bank sign-in
   */
  sync_running: boolean

  /**
   * The user asked to sync the link now, the sync is due and no worker has started it yet. The state
   * stays the one before it, since it reads as syncing only once a worker runs it. A sync waiting for
   * the request budget isn't due until a request frees up
   */
  sync_requested: boolean

  /**
   * When the link's queued import starts, while it waits for the user's other accounts to be linked
   * and join it. The user can start it sooner. Null once a worker may start it, and while the import
   * waits on the request budget or a failed attempt instead
   */
  import_starts_at: string | null

  /** New posted items awaiting their first review, the count the warning and the pause read */
  waiting_new_count: number

  /** Both false while only the user can restart the sync, since the count no longer decides when it syncs */
  paused: boolean
  review_warning: boolean
}

/**
 * Why an import runs: a first link, a link made again after the account was unlinked, or a bank
 * account chosen again after the provider stopped recognizing the linked one, each from a new import
 * start, or the catch-up after a rejected credential was replaced. That catch-up resumes where syncing stopped
 */
export type BankImportKind = 'initial' | 'relink' | 'choose_again' | 'reconnect'

/**
 * Where an import stands. It runs while a sync fetches its next part or could fetch it now. It waits
 * while a failed attempt waits to retry, the bank needs a sign-in, or the provider refused the
 * connection's credential, and waits on the budget until the connection's request budget frees a
 * request, when its link's `sync.next_attempt_at` says when its next part can
 */
export type BankImportState = 'running' | 'waiting' | 'waiting_on_budget' | 'complete'

/**
 * Progress of the import that runs when an account is linked or reconnected. It always
 * completes regardless of the review backlog
 */
export type BankImportProgress = {
  kind: BankImportKind
  state: BankImportState
  requested_start: string
  windows_total: number
  windows_done: number
  items_found: number

  /** Earliest booked transaction the provider returned, null until one arrives */
  earliest_returned_date: string | null
}

/**
 * The link between one account and one bank account, as linking answers it, without its status
 */
export type BankAccountLink = {
  account_id: string
  connection_id: string
  provider: BankProviderId
  provider_name: string

  /** Null once the provider is removed */
  provider_site: string | null

  /** False once the provider is no longer available on this server, when the link syncs nothing */
  provider_available: boolean
  external_account_id: string
  external_account_name: string
  institution_name: string

  /** The calendar day, in the user's profile timezone, from which the bank supplies the account's transactions */
  import_start: string
  linked_at: string
}

/**
 * What an account last linked to, kept after unlinking so a later link reads as a relink and can
 * be checked against the bank account the provider returns this time
 */
export type PreviousBankLink = {
  provider_name: string
  external_account_id: string
  external_account_name: string
  institution_name: string
  unlinked_at: string
}

/**
 * Where a live link stands: syncing, or waiting for the user to choose its bank account again after
 * the provider started listing it differently
 */
export type BankLinkState = 'active' | 'choose_account'

/**
 * A live link with its import and sync status, as the account's page and the list of links read it
 */
export type BankLink = BankAccountLink & {
  state: BankLinkState

  /**
   * Null while the link shows no import's progress: no import runs, it waits for its bank account to
   * be chosen again, or it catches up after a reconnect. Never `complete`
   */
  import: BankImportProgress | null
  sync: BankSyncStatus

  /**
   * The last import or catch-up that fell short, null when none did or the user dismissed it, or when
   * it got nothing and a later sync has since brought booked history from the day it asked from
   */
  history_reminder: BankHistoryReminder | null

  /**
   * The latest day kept though it brought back as many transactions as the provider sends at once,
   * so some of that day's may be missing, as YYYY-MM-DD. Null when no day did or the user dismissed it
   */
  cut_off_day: string | null

  /**
   * Whether the user said this bank gives what a credit card owes as a positive balance, so the bank's
   * balance and the difference on the account are read with the opposite sign
   */
  bank_reports_owed_as_positive: boolean

  /** The date range import running on the link, null while none runs */
  range_import: BankRangeImport | null

  /** Why the link's last date range import stopped or left days out, null when it imported every day asked for */
  range_outcome: string | null
}

/**
 * The reminder an import or catch-up raises when it returns less history than it asked for. Unverified,
 * since a quiet account can simply have had no activity early on
 */
export type BankHistoryReminder = {
  /** The first day the import or catch-up asked from, as YYYY-MM-DD */
  requested_start: string

  /** The earliest booked day it got, more than a week after the requested start, or null when it got none */
  earliest_returned: string | null
}

/**
 * The bank's balance for a linked account beside the ledger's at the end of the bank's balance date,
 * in the account currency's minor units. It only informs, so a difference never adjusts the ledger
 */
export type BankBalance = {
  /** Null when the bank's balance can't be read exactly in the account's currency. It isn't compared */
  amount: number | null

  /** Null when the bank gives none or it can't be read exactly */
  available: number | null

  /** Whether the bank gave an available balance that can't be read exactly. It shows as unavailable */
  available_unreadable: boolean

  /** The moment the bank gives the balance as of */
  balance_date: string

  /** The account's balance at the end of the balance date's day in the user's profile timezone */
  ledger_balance: number

  /** The ledger against the bank, ledger minus bank, null while the amount is */
  difference: number | null
}

/**
 * One account's bank link, read only for the user's own personal accounts. The server refuses any
 * other account, so a group account is never read
 */
export type AccountBankStatus = {
  account_id: string
  link: BankLink | null

  /** What the account was last linked to, only when it has no live link */
  previous_link: PreviousBankLink | null

  /** Only for a live link that has synced and follows its bank account as the provider lists it */
  balance: BankBalance | null

  /** Only while the balances compare and differ once the items waiting are approved, and no import runs */
  balance_match: BalanceMatch | null
}

export type BankField = 'date' | 'amount' | 'description'

/**
 * The bank fields a correction can change
 */
export type CorrectableBankField = BankField

/**
 * The bank fields the ledger row can differ from. They count as the user's own once they do, and
 * Restore bank value puts them back. The ledger has no description of its own to edit
 */
export type EditableBankField = Extract<BankField, 'date' | 'amount'>

/**
 * The values a bank supplies for one booked transaction
 */
export type BankValues = {
  date: string

  /**
   * Signed minor units, money out negative. Null when the bank sent more decimal places than the
   * currency holds. It is never rounded:`raw_amount` holds it and the user enters the amount
   */
  amount: number | null

  /** The amount exactly as the bank sent it, given only when `amount` is null */
  raw_amount: string | null
  description: string

  /** The provider's own note or memo about the payment, never a merchant's name standing in for one. Null when it sent none */
  note: string | null

  /** The merchant the provider names, never the bank's text standing in for one. Null when it named none */
  merchant: string | null
}

export type BankReviewItemKind = 'new' | 'correction' | 'removal'

/** The import rule a value came from */
export type BankReviewRuleReference = {
  id: string
  name: string
}

/**
 * A merchant, category or tag a waiting item is given, with the rule that gave it. The rule is null
 * for one the imported file gave the item itself, and for one matched from the user's past transactions
 */
export type BankReviewGivenValue = {
  id: string
  name: string
  rule: BankReviewRuleReference | null

  /** Set when the value was matched from how the user filed similar past transactions, with no rule behind it */
  auto_matched: boolean
}

/** A category the rules give an item, with its kind */
export type BankReviewGivenCategory = BankReviewGivenValue & {
  kind: 'expense' | 'income' | 'transfer'
}

/**
 * Why a rule's category is left out of an item: a transfer category never fills, an income or expense
 * one fills only the direction its kind names while the user's rules don't set categories in either
 * direction, and an amount of zero or one the bank sent unreadable has no direction
 */
export type CategoryLeftOutReason = 'income_for_money_out' | 'expense_for_money_in' | 'transfer' | 'no_direction'

/**
 * What the user's import rules filled in for one new item, saved on the item as it arrived or as the
 * rules were last applied to it
 */
export type BankReviewRuleFill = {
  merchant: BankReviewGivenValue | null

  /** Its kind may be for the other direction, such as an expense category on a refund */
  category: BankReviewGivenCategory | null
  tags: BankReviewGivenValue[]

  /** The category the rules gave that the item may not take, so the item isn't filled with it */
  category_left_out:
    (Omit<BankReviewGivenCategory, 'rule'> & { rule: BankReviewRuleReference; reason: CategoryLeftOutReason }) | null

  /** The tags the rules give that together pass what one transaction carries, so none is filled in */
  tags_left_out: {
    /** The rules that add them, first checked first */
    rules: BankReviewRuleReference[]
    count: number
    limit: number
    reason: 'too_many'
  } | null
}

/**
 * What the import rules do to the waiting new items of the accounts listed, across every page
 */
export type BankReviewRules = {
  /** Whether approving all would add any waiting item, going by the values saved on each */
  any_addable: boolean

  /**
   * Whether the rules, or whether they set categories in either direction, changed since a waiting item
   * of any of the user's own accounts was put through them
   */
  changed: boolean

  /**
   * The installed check's sentence when an item could be added but every such item sits in an account the
   * check keeps read-only, or null
   */
  read_only_reason: string | null

  /** How far the user is from auto-match starting, or null once it runs or while they apply their rules themselves */
  auto_match_progress: BankReviewAutoMatchProgress | null
}

/** How many imported transactions the user has filed, and how many auto-match needs before it fills any item */
export type BankReviewAutoMatchProgress = {
  filed: number
  needed: number
}

/**
 * One item waiting in the review inbox, outside the ledger and every calculation until acted on
 */
export type BankReviewItem = {
  id: string
  kind: BankReviewItemKind
  account_id: string
  /** Null for a row of an imported file, since a file has no provider */
  provider: BankProviderId | null

  /** What the item says it came from: the provider's name, or the kind of file for an imported row */
  provider_name: string

  /** Whether the bank sent the item or an imported file holds it */
  source: 'bank' | 'file'
  received_at: string

  /** Moves on whenever the item changes, so a bulk add or dismiss takes only what the list showed */
  version: number

  /** The bank's values: the whole item for a new one, the proposal for a correction */
  bank: BankValues

  /** The ledger transaction a correction or removal is about */
  transaction_id: string | null

  /** The approved ledger values a correction would change */
  current: BankValues | null
  changed_fields: CorrectableBankField[]

  /** The fields the correction changes that the user had edited */
  protected_fields: EditableBankField[]

  /** Whether the ledger transaction is split into parts. Its parts must then take a new amount with it */
  is_split?: boolean

  /** What the import rules fill in. Null on a correction or removal, and on a new item no rule matches */
  rule_fill: BankReviewRuleFill | null

  /** The transfer counterparty an imported file gave the item, or null */
  counterparty_account_id: string | null
  counterparty_account_scope: TransferCounterpartyScope | null
}

/**
 * How many items wait of each kind, across every page of the list
 */
export type BankReviewCounts = Record<BankReviewItemKind, number>

/**
 * One account's new items waiting for review, and whether its sync is paused or warned for them.
 * The review block's notice reads it
 */
export type BankReviewBacklog = Pick<BankLink, 'account_id'> &
  Pick<BankSyncStatus, 'waiting_new_count' | 'review_warning' | 'paused'>

/**
 * One page of the review inbox, newest first
 */
export type BankReviewPage = {
  items: BankReviewItem[]
  counts: BankReviewCounts

  /** Read for the first page only, null on the pages after it */
  rules: BankReviewRules | null

  /** Passed back to read the page after this one, null on the last page */
  next_cursor: string | null
}

export type AddReviewItemPayload = {
  category_id: string
  merchant_id: string
  dt: string

  /** Signed minor units, money out negative. Required, so an item whose bank amount is null gets one */
  amount: number
  notes?: string | null
  tag_ids?: string[]
  counterparty_account_id?: string | null
  counterparty_account_scope?: TransferCounterpartyScope | null

  /** The parts the item is split into as it is added, their amounts adding up to its own. Left out to add it unsplit */
  parts?: TransactionPartPayload[]
}

/**
 * The values a bulk add gives every new item it takes. Each keeps its own bank amount, and its own
 * bank date unless one is sent
 */
export type BulkAddReviewValues = {
  merchant_id: string
  category_id: string
  tag_ids?: string[]
  notes?: string
  dt?: string
}

/**
 * Which items a bulk add or dismiss took and which it skipped, each in the order sent. A skipped
 * item changed since the list showed it or was decided elsewhere, and still waits
 */
export type BulkReviewResult = {
  decided_ids: string[]
  skipped_ids: string[]
}

/**
 * What a press of Approve all added
 */
export type ApproveAllResult = {
  added_ids: string[]

  /** The accounts the added items went to, whose ledgers changed */
  account_ids: string[]

  /** More items than one press adds are left to add */
  more_to_add: boolean
}

/**
 * What a press of Approve selected added
 */
export type ApproveSelectedResult = {
  added_ids: string[]

  /** The items sent that weren't added and still wait, since they weren't ready or changed after they were ticked */
  still_waiting_count: number
}

/**
 * What a press of Reapply updated rules did to the waiting items
 */
export type ApplyRulesResult = {
  /** How many waiting items hold different values after the press */
  changed_count: number
}

/**
 * A read-only unsettled bank transaction, outside the ledger and review
 */
export type PendingBankTransaction = {
  id: string
  account_id: string
  date: string

  /** Signed minor units, money out negative, null when it can't be stored exactly */
  amount: number | null

  /** The amount exactly as the bank sent it, given only when `amount` is null */
  raw_amount: string | null
  description: string

  /**
   * When the request that brought it was sent. An account that can't sync keeps its earlier pending
   * transactions, so this is how old they may be
   */
  observed_at: string
}

/**
 * A booked bank record of no amount, listed for awareness and kept out of the ledger, review and
 * every total until the bank drops it
 */
export type BankHold = {
  id: string
  account_id: string
  provider: BankProviderId
  provider_name: string
  date: string
  description: string

  /** The provider's own note about the record, null when it sent none */
  note: string | null

  /** The merchant the provider names, null when it named none */
  merchant: string | null

  /** When the request that brought it was sent */
  observed_at: string
}

/**
 * Where a ledger transaction came from, carried on every transaction response and null on one the
 * user entered by hand
 */
export type TransactionBankSource = {
  provider: BankProviderId
  provider_name: string

  /** The latest values the bank supplied */
  bank_values: BankValues

  /** When the app received the bank's record of the transaction */
  received_at: string

  /** The fields whose ledger value differs from the bank's */
  edited_fields: EditableBankField[]

  /** The waiting correction or removal about this transaction, if any */
  review_item_id: string | null
}

/**
 * The offer to record the gap between the bank's balance and the ledger's as a balance adjustment,
 * leaving out the items still waiting for review, since the bank's balance already holds them
 */
export type BalanceMatch = {
  /**
   * The bank's balance minus the ledger's on the balance date, less waiting_amount, in minor units
   * signed as the ledger keeps them
   */
  amount: number

  /**
   * How much approving the items waiting for review as the bank sent them would move the ledger by
   * the balance date, in signed minor units, zero when nothing waiting changes it
   */
  waiting_amount: number

  /** The day before the import start, the latest day the bank doesn't supply, as YYYY-MM-DD */
  adjustment_date: string
}

export type UnlinkResult = {
  unlinked_account_ids: string[]
}
