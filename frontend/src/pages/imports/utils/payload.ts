import type { AccountsOverview } from '@/api/accounts'
import type { Category } from '@/api/categories'
import type { Merchant } from '@/api/merchants'
import type { TransactionImportPayload, TransactionImportResponse } from '@/api/transaction-imports'
import { getTodayYmd } from '@/utils/date'
import {
  CREATE_ACCOUNT_VALUE,
  getDirectionValuesAgreeError,
  getImportAccountNameTooLongError,
  getImportNoRowsError,
  getNotesCutSummaryPart,
  getRowTooManyTagsReason,
  getTooManyMappingsError,
  getRowSignDisagreesWithCategoryReason,
  getRowsOutsideDateRangeSummaryPart,
  getUnansweredDirectionValuesError,
  IMPORT_DATE_RANGE_CROSSED_ERROR,
  IMPORT_DATE_RANGE_INCOMPLETE_ERROR,
  IMPORT_DATE_RANGE_WINDOW_ERROR,
  IMPORT_NO_ROWS_IN_DATE_RANGE_ERROR,
  MAX_IMPORT_MAPPINGS,
  NO_OUTFLOWS_WARNING,
} from '@/pages/imports/constants'
import {
  BALANCE_ADJUSTMENT_CATEGORY_NAME,
  doesTransferRecordCounterpartyAccount,
  OUTSIDE_ACCOUNT_VALUE,
} from '@/utils/transfers'
import type {
  ColumnMap,
  ColumnValidationErrors,
  ImportAccountSource,
  ImportAmountDirection,
  ImportBuildResult,
  ImportCategoryKind,
  ImportCategoryRename,
  ImportDateRange,
  ImportFileDraft,
  ImportRowFilter,
  ImportRowProblem,
  ImportRuleMatchLookup,
  ImportRuleRow,
} from '@/pages/imports/types'
import type { Currency } from '@/api/currency'
import { getFileAccountSourceId } from './accountMapping'
import { cutNotes } from './cutNotes'
import {
  DEFAULT_IMPORT_AMOUNT_FORMAT,
  type ImportAmountFormat,
  type ImportAmountReading,
  readNormalizedImportAmount,
} from './amountFormats'
import { getCategoryMatchKind, getDebtPaymentImportNote } from './categoryMatching'
import { buildImportAccountMapping, buildImportCategoryMapping } from './importMappings'
import { buildImportMerchantMappings } from './merchantMatching'
import { buildImportTagPayload, type ImportTagAnswers } from './tagMatching'
import { getImportDirectionValues } from './columnMapping'
import { getImportRowId, includeEveryImportRow, joinImportSummaryParts } from './common'
import {
  getImportDateRangeFilter,
  isImportDateRangeCrossed,
  isImportDateRangeIncomplete,
  isImportDateRangeOutsideWindow,
} from './dateRange'
import { labelStagedFiles } from './stagedFiles'
import { getAmountArrangementClashError, getMissingRequiredColumnLabels } from './workflowOptions'
import {
  getCurrencyByAccountSource,
  getImportRowProblem,
  type ImportRowContext,
  type ImportRowJudgement,
  resolveImportRow,
} from './rowResolution'
import { getRuleTagCountOverLimit } from './ruleMatching'
import { type ImportDateFormat, type ImportDateSeparator } from './valueParsers'
import { formatValueList } from '@/utils/formatList'

/**
 * Builds the commit payload for the generic CSV import flow from the staged files and every mapping
 * choice made so far, collecting every validation problem along the way instead of stopping at the
 * first one
 *
 * Returns the built payload only when no error was collected. A mapping or column problem instead
 * returns every accumulated error with a null payload, so the caller can show them all at once. A row
 * that can't be converted is left out of the payload and listed in `rowProblems` with its reason, as
 * the imports from other apps leave out and list theirs
 *
 * A row dated outside the chosen dates is left out on purpose rather than refused, so it is neither
 * sent nor listed, and nothing else about it is judged
 */
export function buildTransactionImportPayload({
  accountById,
  accountCreateCurrencies,
  accountCreateInstitutions,
  accountCreateTypes,
  accountMappings,
  accountSources,
  categoryById,
  categoryCreateKinds,
  categoryMappings,
  categoryRenames = {},
  categoryTypesBySource,
  columnMap,
  columnValidationErrors,
  currencies,
  dateFormat,
  dateSeparator = 'automatic',
  timeZone,
  dateRange,
  amountFormat = DEFAULT_IMPORT_AMOUNT_FORMAT,
  directionAnswers,
  files,
  importedCategories,
  merchantAnswers,
  tagAnswers,
  ruleMatches = null,
}: {
  accountById: Map<string, AccountsOverview>
  accountCreateCurrencies: Record<string, string>
  accountCreateInstitutions: Record<string, string>
  accountCreateTypes: Record<string, string>
  accountMappings: Record<string, string>
  accountSources: ImportAccountSource[]
  categoryById: Map<string, Category>
  categoryCreateKinds: Record<string, ImportCategoryKind>
  categoryMappings: Record<string, string>

  /** New categories created under another name, because an existing category holds their own */
  categoryRenames?: Record<string, ImportCategoryRename>
  categoryTypesBySource: Record<string, string>
  columnMap: ColumnMap
  columnValidationErrors: ColumnValidationErrors
  currencies: Currency[]
  dateFormat: ImportDateFormat | null
  dateSeparator?: ImportDateSeparator
  timeZone?: string

  /** The dates the import is limited to, which every caller passes so a forgotten range fails the type-check */
  dateRange: ImportDateRange
  amountFormat?: ImportAmountFormat | null

  /** What each word in a mapped Direction column means, keyed by the folded value */
  directionAnswers: Record<string, ImportAmountDirection>
  files: ImportFileDraft[]
  importedCategories: string[]

  /**
   * What the user answered about the file's merchant names, absent where no merchant column is
   * mapped and there are none to answer
   */
  merchantAnswers?: {
    importedMerchants: string[]
    matchedMerchantByKey: Map<string, Merchant>
    merchantMappings: Record<string, string>
    merchantCreateNames: Record<string, string>
  }

  /**
   * What the user answered about the file's tag names, absent where no tags column is mapped and
   * there are none to answer
   */
  tagAnswers?: ImportTagAnswers

  /**
   * What the user's import rules give each row, by the row's identity, null while they have not
   * answered. A rule's category decides which kind a row's sign is judged against, and a row the
   * rules leave with more tags than a transaction carries is left out and listed
   */
  ruleMatches?: ImportRuleMatchLookup | null
}): ImportBuildResult {
  // Two kinds of problem, kept apart because only one of them makes judging a row meaningless. An
  // unanswered mapping question leaves every row looking broken for want of the answer, while a
  // column whose values do not fit the field is a statement about the rows themselves, and those
  // rows are exactly what the caller lists. A column problem also leads the returned list, since it
  // quotes a value the user has to go and find, where an unanswered question is a blank the step it
  // belongs to already shows
  const errors: string[] = []
  const columnErrors: string[] = []
  const addError = (message: string) => {
    if (!errors.includes(message)) errors.push(message)
  }

  if (files.length === 0) addError('Upload a CSV file.')
  for (const file of files) {
    if (file.error) addError(`"${file.name}" can't be imported. ${file.error}`)
  }

  const missingRequired = getMissingRequiredColumnLabels(columnMap)
  if (missingRequired.length > 0) addError(`Map the required columns: ${formatValueList(missingRequired)}.`)

  const arrangementClash = getAmountArrangementClashError(columnMap)
  if (arrangementClash) addError(arrangementClash.message)

  // A Direction column the mapping step has already refused, or one contradicting a side column,
  // gives no row a direction. Both are reported in their own right, and neither leaves the panel
  // where the words are answered on screen, so nothing here asks for an answer the user cannot give
  const isDirectionColumnUnusable =
    Boolean(columnMap.amount_direction) &&
    (Boolean(columnValidationErrors[columnMap.amount_direction]) || arrangementClash !== null)

  // Asked before any row is judged, for the reason the date format is: without an answer every row
  // reads as one with no amount, which is a file full of broken rows rather than one question
  // waiting on the mapping step
  //
  // A range that cannot be applied yet comes with an error of its own below, before any row is
  // read, so reading every row in its place only decides which Direction words this build asks about
  const isRowIncluded =
    getImportDateRangeFilter({ columnMap, dateFormat, dateSeparator, timeZone, dateRange }) ?? includeEveryImportRow
  if (!isDirectionColumnUnusable) {
    for (const message of getDirectionAnswerErrors(files, columnMap, directionAnswers, isRowIncluded)) addError(message)
  }

  // Counted off the distinct values the files hold rather than the mappings answered so far, so the
  // refusal does not wait for answers that cannot change it. Mapping a thousand categories by hand
  // and only then being told the import cannot run is the whole reason this is asked here
  if (accountSources.length > MAX_IMPORT_MAPPINGS) {
    addError(getTooManyMappingsError('account', accountSources.length))
  }
  if (importedCategories.length > MAX_IMPORT_MAPPINGS) {
    addError(getTooManyMappingsError('category', importedCategories.length))
  }

  // Without a settled format every row would fail its own date check, which reads as a file full of
  // bad dates rather than one unanswered question
  if (columnMap.dt && !dateFormat) addError('Choose the date format this import is written in.')
  if (isImportDateRangeIncomplete(columnMap, dateRange)) addError(IMPORT_DATE_RANGE_INCOMPLETE_ERROR)
  if (isImportDateRangeOutsideWindow(columnMap, dateRange, timeZone)) addError(IMPORT_DATE_RANGE_WINDOW_ERROR)
  if (isImportDateRangeCrossed(columnMap, dateRange)) addError(IMPORT_DATE_RANGE_CROSSED_ERROR)
  if ((columnMap.amount || columnMap.amount_out || columnMap.amount_in) && !amountFormat) {
    addError('Choose the amount format this import is written in.')
  }

  const mappedHeaders = new Set(Object.values(columnMap).filter(Boolean))
  for (const [header, message] of Object.entries(columnValidationErrors)) {
    if (mappedHeaders.has(header) && !columnErrors.includes(message)) columnErrors.push(message)
  }

  const accounts: TransactionImportPayload['accounts'] = []
  for (const source of accountSources) {
    const choice = accountMappings[source.id] ?? ''
    if (choice === OUTSIDE_ACCOUNT_VALUE) {
      // The dropdown only offers this answer where no row is written to the source, so it survives
      // here when a file added later carries rows for a name that was answered this way
      if (source.isCounterpartyOnly) accounts.push({ source: source.id, outside: true })
      else addError(`${source.label} can't be set to Outside this app: it has rows of its own`)
      continue
    }

    // Only a counterparty source is offered an archived or read-only account, and pointing the
    // account column at that same column afterwards turns it into a source rows are written to while
    // its answer stands, which the dropdown no longer offers and the API refuses
    const built = buildImportAccountMapping(
      {
        source: source.id,
        label: source.label,
        name: source.label,
        choice,
        createDetails: {
          accountType: accountCreateTypes[source.id],
          currency: accountCreateCurrencies[source.id],
          institutionId: accountCreateInstitutions[source.id],
        },
        accountById,
        takesRows: !source.isCounterpartyOnly,
        refusesGroupAccount: false,
        getNameTooLongError: getImportAccountNameTooLongError,
      },
      addError,
    )
    if (built) accounts.push(built.mapping)
  }

  const categories: TransactionImportPayload['categories'] = []
  const createdByKey = new Map<string, { label: string; kind: ImportCategoryKind }>()

  // Only a transfer category records where the money went, so the rule is settled per category
  // source once and read back for every row using it
  const recordsCounterpartyBySource: Record<string, boolean> = {}

  // The kind each category source settles on, read back per row to spot an amount moving the other
  // way. A source mapped to an existing category takes that category's kind
  const kindByCategorySource: Record<string, ImportCategoryKind> = {}

  // The category each source will actually use, including an existing category the create answer
  // reuses, read back only after a row passes its blocking validation
  const categoryBySource: Record<string, Category | undefined> = {}
  for (const source of importedCategories) {
    // A create answer reuses a category of the same name where one exists, compared with capitals
    // folded, so the row is judged against the category it will actually land on rather than against
    // the name the file spells. That is what puts a source called BALANCE ADJUSTMENT on the system
    // category recording no counterparty account, as Balance Adjustment already is
    const built = buildImportCategoryMapping(
      {
        source,
        label: source,
        createName: source,
        choice: categoryMappings[source] ?? '',
        createKind: getCategoryMatchKind('', categoryCreateKinds[source], categoryTypesBySource[source], categoryById),
        rename: categoryRenames[source],
        categoryById,
        createdByKey,
        refusesGroupCategory: false,
      },
      addError,
    )
    if (!built) continue

    // The backend matches Balance Adjustment by name alone, so a personal category sharing that
    // name records no counterparty here either
    recordsCounterpartyBySource[source] =
      built.kind !== null &&
      doesTransferRecordCounterpartyAccount(
        built.kind,
        (built.category?.name ?? built.name) === BALANCE_ADJUSTMENT_CATEGORY_NAME,
      )
    if (built.kind) kindByCategorySource[source] = built.kind
    categoryBySource[source] = built.category
    categories.push(built.mapping)
  }

  // Only the merchant names answered differently from what the commit would do unasked are carried,
  // so a file with thousands of distinct descriptors nobody touched declares none of them
  const merchants: TransactionImportPayload['merchants'] = []
  if (merchantAnswers) {
    if (merchantAnswers.importedMerchants.length > MAX_IMPORT_MAPPINGS) {
      addError(getTooManyMappingsError('merchant', merchantAnswers.importedMerchants.length))
    }
    const built = buildImportMerchantMappings(merchantAnswers)
    merchants.push(...built.mappings)
    for (const message of built.errors) addError(message)
  }

  // Tags are carried the same way, only where the user answered differently from the commit's own match
  const tags: TransactionImportPayload['tags'] = buildImportTagPayload(tagAnswers, addError)

  // Judging rows before every mapping they depend on is answered blames them for the answer being
  // missing: with no date format settled, every row reads as one whose date does not fit
  //
  // An unusable Direction column is the same case reached without an entry in `errors`, since what
  // is wrong with it is reported against the column instead. Judging rows against it would list
  // every one of them as an amount that is blank, beside the Amount cells holding those amounts
  if (errors.length > 0 || isDirectionColumnUnusable) {
    return {
      errors: [...columnErrors, ...errors],
      rowProblems: [],
      warnings: [],
      rowWarnings: [],
      payload: null,
      ruleRows: [],
      cutNoteCount: 0,
    }
  }

  const rowContext: ImportRowContext = {
    columnMap,
    dateFormat,
    dateSeparator,
    timeZone,
    amountFormat,
    directionAnswers,
    currencyByAccountSource: getCurrencyByAccountSource(accountMappings, accountById, accountCreateCurrencies),
  }
  const rowJudgement: ImportRowJudgement = {
    currencies,
    accountMappings,
    recordsCounterpartyBySource,
    todayYmd: getTodayYmd(timeZone),
  }

  const rows: TransactionImportPayload['rows'] = []
  const rowProblems: ImportRowProblem[] = []
  const rowWarnings: ImportRowProblem[] = []
  const ruleRows: ImportRuleRow[] = []
  let outsideRangeRowCount = 0
  let cutNoteCount = 0
  const fileAccountSourceId = getFileAccountSourceId(files)
  const fileLabels = labelStagedFiles(files)
  for (const [fileIndex, file] of files.entries()) {
    for (const [rowIndex, row] of file.rows.entries()) {
      if (!isRowIncluded(row)) {
        outsideRangeRowCount += 1
        continue
      }

      const rowId = getImportRowId(file.id, rowIndex)
      const resolved = resolveImportRow(row, fileAccountSourceId, rowContext)
      const ruleMatch = ruleMatches?.get(rowId)
      const tagCountOverLimit = getRuleTagCountOverLimit(ruleMatch)
      const problem =
        getImportRowProblem(resolved, rowJudgement) ??
        (tagCountOverLimit === null ? null : getRowTooManyTagsReason(tagCountOverLimit))
      if (problem) {
        rowProblems.push({
          id: rowId,
          fileName: fileLabels[fileIndex],
          // Its position among the file's data rows, which is not the line it sits on: parsing
          // drops blank lines and folds a quoted value carrying a newline into one row
          rowNumber: rowIndex + 1,
          cells: row,
          reason: problem,
        })
        continue
      }

      // One source row keeps one warning-table identity even when more than one note applies
      const warningReasons: string[] = []

      // The row is filed under the category a rule gives it, where one does, so its sign and its note
      // are judged against that one and not the file's
      const ruleCategory = ruleMatch?.category ? categoryById.get(ruleMatch.category.id) : undefined
      const categoryKind = ruleCategory?.kind ?? kindByCategorySource[resolved.categorySource]
      if (doesSignDisagreeWithCategoryKind(resolved.amountReading, categoryKind)) {
        // Only an expense or an income category reaches here, since the check above judges no
        // other kind, so the note can say which of the two this row is filed under
        warningReasons.push(getRowSignDisagreesWithCategoryReason(categoryKind as 'expense' | 'income'))
      }

      const debtPaymentNote = getDebtPaymentImportNote(ruleCategory ?? categoryBySource[resolved.categorySource])
      if (debtPaymentNote) warningReasons.push(debtPaymentNote)

      if (warningReasons.length > 0) {
        rowWarnings.push({
          id: rowId,
          fileName: fileLabels[fileIndex],
          rowNumber: rowIndex + 1,
          cells: row,
          reason: warningReasons.join(' '),
        })
      }

      // A note over the limit is cut and the row kept, so the import says how many were cut
      const sentNotes = cutNotes(resolved.notes)
      if (sentNotes.isCut) cutNoteCount += 1
      const payloadRow = toPayloadRow(resolved, sentNotes.notes)
      rows.push(payloadRow)

      // Asked about the very row sent. A new account has no id yet, so a rule's account condition
      // can't name it, and a row filed as a transfer is left alone by the rules
      const accountChoice = accountMappings[resolved.accountSource]
      ruleRows.push({
        id: rowId,
        request: {
          description: payloadRow.merchant_name ?? null,
          note: payloadRow.notes ?? null,
          amount: payloadRow.amount,
          currency: resolved.currency,
          account_id: accountChoice === CREATE_ACCOUNT_VALUE ? null : accountChoice,
          is_transfer: kindByCategorySource[resolved.categorySource] === 'transfer',
          tag_names: payloadRow.tag_names,
        },
      })
    }
  }

  // Importing nothing isn't an import, so a file whose every row is left out says so beside Commit
  // import as well as listing each row. Where the chosen dates left any row out, the file does hold
  // rows, so saying it has none would be wrong even when a row inside the dates was refused, and that
  // row is still listed. The generic message is kept for a file with no rows at all
  if (rows.length === 0) {
    addError(outsideRangeRowCount > 0 ? IMPORT_NO_ROWS_IN_DATE_RANGE_ERROR : getImportNoRowsError('import'))
  }

  const warnings = getImportWarnings(rows, columnMap)
  const allErrors = [...columnErrors, ...errors]
  if (allErrors.length > 0) {
    return { errors: allErrors, rowProblems, warnings, rowWarnings, payload: null, ruleRows: [], cutNoteCount: 0 }
  }
  return {
    errors: [],
    rowProblems,
    warnings,
    rowWarnings,
    payload: { accounts, categories, merchants, tags, rows },
    ruleRows,
    cutNoteCount,
  }
}

/**
 * Shapes one resolved row as the payload carries it, with the notes it is sent with
 */
function toPayloadRow(
  resolved: ReturnType<typeof resolveImportRow>,
  notes: string | null,
): TransactionImportPayload['rows'][number] {
  return {
    account_source: resolved.accountSource,
    category_source: resolved.categorySource,
    dt: resolved.dt,
    amount: resolved.amount,
    merchant_name: resolved.merchantName,
    notes,
    tag_names: resolved.tagNames,
    counterparty_account_source: resolved.counterpartySource,
  }
}

/**
 * Reports whether a row is money going the way its category does not usually record
 *
 * A refund inside an expense category is real data, so this is only ever a warning. It is worth
 * saying because the app then counts the row two ways: cash flow reads the sign, while the category
 * total reads the kind, and the two numbers describe the same row differently
 *
 * A transfer has no direction rule anywhere in the app, and an amount of zero has no direction at
 * all, so neither is judged
 */
function doesSignDisagreeWithCategoryKind(amount: ImportAmountReading | null, kind: ImportCategoryKind | undefined) {
  if (!amount || amount.isZero) return false

  if (kind === 'expense') return amount.sign !== 'negative'
  if (kind === 'income') return amount.sign === 'negative'
  return false
}

/**
 * Reports what is still wrong with the answers given for a mapped Direction column
 *
 * A word nobody answered leaves its rows with no direction, and two words answered the same way
 * leave the file with no direction at all, so both stop the commit. Neither is checked where no
 * Direction column is mapped, since there is nothing to answer, nor where the caller has already
 * found the column unusable
 */
function getDirectionAnswerErrors(
  files: ImportFileDraft[],
  columnMap: ColumnMap,
  directionAnswers: Record<string, ImportAmountDirection>,
  isRowIncluded: ImportRowFilter,
) {
  if (!columnMap.amount_direction) return []

  const values = getImportDirectionValues(files, columnMap.amount_direction, isRowIncluded)
  if (values.length === 0) return []

  const unanswered = values.filter((value) => !directionAnswers[value.key])
  if (unanswered.length > 0) return [getUnansweredDirectionValuesError(unanswered.map((value) => value.label))]

  const answered = values.map((value) => directionAnswers[value.key])
  if (answered.length === 2 && answered[0] === answered[1]) return [getDirectionValuesAgreeError(answered[0])]

  return []
}

/**
 * Collects what is worth saying about an import that is otherwise ready to go
 *
 * A file where nothing is negative has almost certainly been read the wrong way round, so every
 * expense would import as income. It is a warning rather than a refusal because a file of nothing
 * but income is a real thing to import
 *
 * Skipped only where money in is the one amount column mapped, since every row of such a file is
 * positive whatever the data says and the warning would fire on every one of them. Every other
 * arrangement is asked, including a two-sided file whose money out column happens to be empty: that
 * is indistinguishable from the two sides being mapped the wrong way round, and a warning nobody
 * needed costs less than a month of spending imported as income
 *
 * What it cannot do is tell a file read backwards from a file that really is all inflows, so it
 * describes what the rows say rather than diagnosing which of the two it is
 */
function getImportWarnings(rows: TransactionImportPayload['rows'], columnMap: ColumnMap) {
  if (rows.length === 0) return []
  if (columnMap.amount_in && !columnMap.amount_out && !columnMap.amount) return []

  const hasOutflow = rows.some((row) => {
    const amount = readNormalizedImportAmount(row.amount)
    return amount !== null && !amount.isZero && amount.sign === 'negative'
  })
  return hasOutflow ? [] : [NO_OUTFLOWS_WARNING]
}

/**
 * Formats a completed import's created counts into the summary for the progress overlay
 *
 * The rows it left out, and those the save found already in their account, join the line only when
 * there were some, so a file that imported whole reads as it always has. The ones already there
 * are said to be in the account only when the import went to one
 *
 * @param skippedCount - Rows the import was started without, because they can't be converted
 * @param outsideRangeCount - Rows the import was started without, because they are dated outside
 *   the chosen dates
 * @param cutNoteCount - Rows imported with their notes cut to the most a transaction holds
 */
export function formatImportSummary(
  result: TransactionImportResponse,
  skippedCount: number,
  outsideRangeCount: number,
  cutNoteCount = 0,
) {
  const waiting = result.transactions_waiting ?? 0
  const parts = [
    // Rows held for review replace the imported count when nothing else was written, as a file the person
    // applies their rules to themselves leaves them all waiting
    ...(result.transactions_created > 0 || waiting === 0
      ? [`${result.transactions_created} transaction${result.transactions_created === 1 ? '' : 's'} imported`]
      : []),
    ...(waiting > 0 ? [`${waiting} transaction${waiting === 1 ? '' : 's'} waiting for review`] : []),
    `${result.accounts_created} account${result.accounts_created === 1 ? '' : 's'} created`,
    `${result.categories_created} categor${result.categories_created === 1 ? 'y' : 'ies'} created`,
  ]
  if (result.transactions_already_imported > 0) {
    // One file can hold statements for several accounts, where "the account" would name only one
    const accountCount = new Set(Object.values(result.account_source_ids)).size
    parts.push(
      `${result.transactions_already_imported} ${accountCount > 1 ? 'already imported' : 'already in the account'}`,
    )
  }
  if (skippedCount > 0) parts.push(`${skippedCount} skipped`)
  if (outsideRangeCount > 0) parts.push(getRowsOutsideDateRangeSummaryPart(outsideRangeCount))
  if (cutNoteCount > 0) parts.push(getNotesCutSummaryPart(cutNoteCount))

  return joinImportSummaryParts(parts)
}
