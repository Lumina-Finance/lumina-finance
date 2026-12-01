import type { AccountsOverview } from '@/api/accounts'
import type { Category } from '@/api/categories'
import type { ImportRuleMatchRow, ImportRuleRowMatch } from '@/api/import-rules'
import type { Transaction } from '@/api/transactions'
import type { TransactionImportPayload } from '@/api/transaction-imports'
import type { ImportDelimiter } from './utils/csv'

export type ColumnTarget =
  | 'account_id'
  | 'dt'
  | 'category_id'
  | 'amount'
  | 'amount_out'
  | 'amount_in'
  | 'amount_direction'
  | 'currency'
  | 'merchant_id'
  | 'notes'
  | 'tag_ids'
  | 'counterparty_account_id'

/**
 * How a column target is required, which is also what heads it in the mapping dropdown
 *
 * The amount group is its own answer because the three fields in it share one requirement between
 * them: an import needs at least one of them mapped. The two sides go together, or either one alone
 * where the file holds money going only one way, and the single signed column never sits beside a
 * side, since a file states its amounts one way or the other
 *
 * The direction group holds one field and is required by nothing, but it heads itself rather than
 * sitting among the optional fields, because it only means anything beside the single Amount column
 * and the heading is where that belongs
 */
export type ColumnTargetGroup = 'required' | 'amount' | 'direction' | 'optional'

/**
 * Whether money is leaving the account or arriving in it
 */
export type ImportAmountDirection = 'out' | 'in'

/**
 * Why a row cannot be read from the columns carrying its amount
 *
 * A fact about the row's cells rather than a message, since reading a row and judging it are kept
 * apart and only the judgement puts words to it
 *
 * The first five are the file writing money out and money in in separate columns. The last two
 * are the file carrying its direction in a column of words, read alongside a single Amount column.
 * A file uses one arrangement or the other, so only one of these can ever be reached
 */
export type ImportAmountProblem =
  | 'bothFilled'
  | 'neitherFilled'
  | 'sideStatesZero'
  | 'outSideStatesPlus'
  | 'inSideStatesMinus'
  | 'directionBlank'
  | 'directionSignDisagrees'

/** The two fields a file uses when it keeps its money going out and its money coming in apart */
export type ImportAmountSideTarget = 'amount_out' | 'amount_in'

export type ColumnMap = Record<ColumnTarget, string>
export type ColumnValidationErrors = Record<string, string>
export type CsvRow = Record<string, string>

/**
 * Decides whether a row takes part in the import. It reads the row's own cells and never its
 * position, so a row filtered out keeps the id and row number everything else knows it by
 */
export type ImportRowFilter = (row: CsvRow) => boolean

/**
 * The dates an import is limited to, both ends included. Each end is a whole yyyy-mm-dd day, empty
 * for no limit on that side, or null while it is only partly typed, which blocks the import rather
 * than reading as no limit
 */
export type ImportDateRange = {
  from: string | null
  to: string | null
}
export type ImportCategoryKind = Category['kind']
export type ImportDataSource = 'generic' | 'firefly' | 'actual' | 'ofx' | 'qif'

/** Whether a page adds files the user already has, or moves a history over from another app */
export type ImportFlowKind = 'import' | 'migrate'
export type ImportOverlayPhase = 'idle' | 'importing' | 'success' | 'error' | 'cancelled'
export type ImportProgressStepStatus = 'active' | 'queued' | 'done'

/**
 * One stage of a multi-stage import, listed under the overlay spinner
 *
 * A done step is struck off in place and leaves the stack once the flow drops
 * it from the list, so the stage in progress is always the top line
 */
export interface ImportProgressStep {
  id: string
  label: string
  status: ImportProgressStepStatus
}

/**
 * The name a new category is created under in place of its own, because an existing category
 * already holds its own name for another kind
 */
export interface ImportCategoryRename {
  name: string

  /** The source's own name, as the export names it */
  sourceName: string

  /** The type the new category is created with */
  kind: ImportCategoryKind

  /** The category holding the source's own name, which the step names to say why */
  heldBy: Category

  /** Whether the name is still the one the import proposed, which the step flags until the user answers */
  isProposed: boolean
}

/** What the user chose for an account the import creates, after the proposals are applied */
export interface ImportAccountCreateDetails {
  accountType: string
  currency: string
  institutionId: string
}

export interface ImportAccountSource {
  id: string
  label: string
  matchText: string

  /** True when no row is written to this source, which is the only case that can answer "outside" */
  isCounterpartyOnly: boolean
}

export interface ImportFileDraft {
  id: string

  /** The id of the first file removed ahead of this one, which the import's answers stay held under */
  identityId?: string
  name: string
  size: number
  headers: string[]
  hasHeaderRow: boolean
  rows: CsvRow[]
  error: string | null

  /**
   * Something worth saying about a file that still staged, such as characters the decoder could not
   * read, told apart from `error` because the file is usable and the import can go ahead
   *
   * Optional rather than nullable, since only the reader sets it and every other way a draft is
   * built has nothing to say
   */
  notice?: string

  /**
   * The separator the general reader read the file with, detected or chosen by the user. Absent where
   * a tool-specific reader read the file or reading stopped before the parser
   */
  delimiter?: ImportDelimiter

  /** Where the general reader read the table from, in a flow that offers reading choices */
  reading?: CsvReading
}

/**
 * The reading choices a flow gives the CSV reader: the header row, counted from 1 on the file's
 * non-blank lines, and how many lines to leave out from the end. A header row given is always read
 * as headings, and one left out is found
 */
export type CsvReadingChoices = {
  headerRow?: number
  skipLastRows?: number
}

/** One line of the reading preview, as the reader split it */
export type CsvPreviewLine = {
  rowNumber: number
  cells: string[]
  isSkipped: boolean
}

/** Where the reader read the table from, with the first and last lines of the file to show it */
export type CsvReading = {
  /** Null when the table has no heading row, so a later re-read looks again rather than forcing one */
  headerRow: number | null
  skipLastRows: number

  /** Whether the reader found the count itself, so it belongs to this file and is not carried to another */
  isSkipLastRowsDetected: boolean

  /** What Skip last rows should be, when the file was refused for a wide line that may start a summary */
  suggestedSkipLastRows?: number
  preview: CsvPreviewLine[]
}

/**
 * Keeps all three amount fields as exact signed minor units for import previews only
 *
 * This in-memory representation is not the JSON transaction contract used by the API
 */
export type ExactPreviewTransaction = Omit<Transaction, 'amount' | 'account_amount' | 'base_currency_amount'> & {
  amount: bigint
  account_amount: bigint
  base_currency_amount: bigint
}

export interface PreviewTransactionRow {
  id: string
  accountInstitution: AccountsOverview['institution']
  accountName: string
  category: Category | undefined
  currency: string
  dateLabel: string
  transaction: Transaction | ExactPreviewTransaction

  /** Name behind the transaction's counterparty account, since the preview has no account list to read */
  counterpartyAccountName?: string

  /** Whether an import rule chose the merchant, so the merchant step's answers leave it as it is */
  isMerchantFromRule?: boolean
}

/**
 * One row the import rules are asked about: the row the save would send, with the identity the
 * preview and the warnings find its answer by
 */
export interface ImportRuleRow {
  /** Identity of the row within the import */
  id: string
  request: ImportRuleMatchRow
}

/** The import rules being asked about the rows, or the failure of that. The steps that depend on the answer show it */
export interface ImportRuleCheckState {
  status: 'loading' | 'failed'

  /** What the check failed with, read for the reason shown */
  error: unknown
  onRetry: () => void
}

/** What the rules give each row they were asked about, by the row's identity */
export type ImportRuleMatchLookup = Map<string, ImportRuleRowMatch>

/**
 * One row the import has something to say about, against its position among the file's data rows
 *
 * Used for both kinds: a row that cannot be converted, and one that will be taken but is probably
 * not what the user meant. What it means is decided by the list it is in rather than by the shape
 *
 * The cells are the row as it was read, so the table can show it under the file's own headers
 */
export interface ImportRowProblem {
  /** Identity of the row within the staged file, which the preview reads to leave it out */
  id: string

  /** The staged file the row is in, which a table names when several files were staged. Row numbers restart in each */
  fileName?: string
  rowNumber: number
  cells: CsvRow
  reason: string
}

export interface ImportBuildResult {
  errors: string[]
  rowProblems: ImportRowProblem[]

  /**
   * Things worth saying about the import that do not stop it
   *
   * Kept apart from `errors`, which the commit button waits on. A warning describes data that is
   * probably wrong but might be exactly what the user meant, so refusing it would be worse
   */
  warnings: string[]

  /**
   * Rows the import will take but that are probably not what the user meant, listed the same way a
   * refused row is. The commit does not wait on these
   */
  rowWarnings: ImportRowProblem[]
  payload: TransactionImportPayload | null

  /**
   * Every row of the payload, as the import rules are asked about it, in the order the payload
   * holds them. Empty while the payload is not built
   */
  ruleRows: ImportRuleRow[]

  /** How many rows of the payload had their notes cut to the most a transaction holds */
  cutNoteCount: number
}

/**
 * Why no file can be staged yet, shown over the upload control
 *
 * A block the user has to act on is told apart from one that clears itself, so waiting on an
 * ordinary page load is not dressed as an error
 */
export interface ImportUploadBlock {
  message: string
  isFailure: boolean
}

/**
 * What a provider import changes, keeps and leaves behind, shown before anything is staged
 *
 * The groups are ordered by what it costs to not know: the one thing whose totals will not match,
 * then data that arrives in a new shape, then what stays behind
 */
export interface ImportExpectations {
  intro: string

  /** The difference whose figures will not tie back to the source app */
  deviation: string

  /** Each concept that arrives intact in a new shape, as the user knows it and what it becomes */
  changes: { source: string; lumina: string }[]

  /**
   * Everything left behind, grouped by what it applies to and listed without saying which might
   * arrive later, since a hint otherwise would be read as a promise
   */
  leftBehind: { group: string; items: string[] }[]
}
