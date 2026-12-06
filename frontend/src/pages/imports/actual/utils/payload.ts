import type { AccountsOverview } from '@/api/accounts'
import type { Category } from '@/api/categories'
import type { Currency } from '@/api/currency'
import type { JournalImportPayload, JournalImportRow } from '@/api/provider-imports'
import type { TransactionImportCategoryMapping } from '@/api/transaction-imports'
import { cutNotes, getNoteLength } from '@/pages/imports/utils/cutNotes'
import {
  ACTUAL_TRANSACTION_DECIMALS,
  getActualAccountNameTooLongError,
  getActualAmountPrecisionReason,
  getActualCategoryNameTooLongError,
  getActualFileCurrencyError,
  getActualMixedCurrencyError,
  getActualPaymentCategoryError,
  getActualSharedAccountError,
  getActualTransferCategoryError,
} from '@/pages/imports/actual/constants'
import type {
  ActualAccountSource,
  ActualCategorySource,
  ActualJournal,
  ActualJournalEntry,
  ActualSkippedRow,
} from '@/pages/imports/actual/types'
import {
  CREATE_ACCOUNT_VALUE,
  MAX_IMPORT_MAPPINGS,
  getImportNoRowsError,
  getTooManyMappingsError,
  IMPORT_CATEGORY_NAME_MAX_LENGTH,
  JOURNAL_ROW_FIELD_MAX_LENGTHS,
  getRowNoteCutReason,
} from '@/pages/imports/constants'
import type { ImportAccountCreateDetails, ImportCategoryKind, ImportCategoryRename } from '@/pages/imports/types'
import { buildImportAccountMapping, buildImportCategoryMapping } from '@/pages/imports/utils/importMappings'
import { MIGRATE_WORDING } from '@/pages/imports/utils/flowWording'
import { buildImportTagPayload, getJournalImportedTags, type ImportTagAnswers } from '@/pages/imports/utils/tagMatching'
import { findCurrencyExponent } from '@/utils/moneyInput'
import { formatScaledAmount } from './amounts'
import { canCarryActualTransfer } from './categories'
import { formatHundredths } from './normalise'

export interface ActualImportAnswers {
  accountMappings: Record<string, string>
  accountCreateDetails: Record<string, ImportAccountCreateDetails>
  accountById: Map<string, AccountsOverview>
  categoryMappings: Record<string, string>
  categoryCreateKinds: Record<string, ImportCategoryKind>

  /** New categories created under another name, because an existing category holds their own */
  categoryRenames: Record<string, ImportCategoryRename>
  categoryById: Map<string, Category>
  currencies: Currency[]

  /** The currency the file records for the budget, which every account must then be in */
  fileCurrency: string | null

  /** Category sources the selected budgets track, which the budgets request declares */
  budgetCategorySources: ReadonlySet<string>

  /** What the user answered about the export's tag names, absent where the rows carry none */
  tagAnswers?: ImportTagAnswers
}

export interface ActualImportBuild {
  errors: string[]
  payload: JournalImportPayload | null

  /** The one currency every account is in, once the answers settle one */
  currency: string | null

  /** Rows left out because their amount doesn't fit the currency they are written in */
  skippedRows: ActualSkippedRow[]

  /** Account sources the upload writes to or creates, and category sources it files rows under */
  writtenSources: { accounts: ReadonlySet<string>; categories: ReadonlySet<string> }

  /** Accounts the import creates for accounts Actual has closed, archived once written */
  archiveAccountSources: string[]

  /** Mappings for the category sources the selected budgets track, some of which no row uses */
  budgetCategoryMappings: TransactionImportCategoryMapping[]

  /** How many rows the import sends with their notes cut to the most a transaction holds */
  cutNoteCount: number

  /** Those rows, shown in the preview as worth a look since the import keeps only the start of their notes */
  cutNoteRows: ActualSkippedRow[]
}

/**
 * Compiles a normalised Actual budget, with its payments to off-budget accounts filed the way the
 * user chose, and the user's answers into the upload, or the errors that stop it
 *
 * Every Actual account is sent, so one without rows still comes across when the user creates it,
 * and one Actual has closed is archived when the import creates it, unless it holds a row dated
 * after today. Refusals the commit would give for the whole import are caught here instead,
 * naming what to answer differently
 */
export function buildActualImportPayload(journal: ActualJournal, answers: ActualImportAnswers): ActualImportBuild {
  const errors: string[] = []
  const addError = (message: string) => {
    if (!errors.includes(message)) errors.push(message)
  }

  if (journal.accounts.length > MAX_IMPORT_MAPPINGS)
    addError(getTooManyMappingsError('account', journal.accounts.length, MIGRATE_WORDING))
  if (journal.categories.length > MAX_IMPORT_MAPPINGS)
    addError(getTooManyMappingsError('category', journal.categories.length, MIGRATE_WORDING))

  const { accounts, accountCurrencies, archiveAccountSources } = buildAccountMappings(journal, answers, addError)
  const currencySet = [...new Set(accountCurrencies.values())].sort()
  if (currencySet.length > 1) addError(getActualMixedCurrencyError(currencySet))
  const currency = currencySet.length === 1 ? currencySet[0] : null

  // Amounts are read in the file's own currency, so an account in any other would take them at the
  // wrong value
  if (answers.fileCurrency) {
    const mismatched = journal.accounts.filter((source) => {
      const accountCurrency = accountCurrencies.get(source.id)
      return accountCurrency && accountCurrency !== answers.fileCurrency
    })
    if (mismatched.length > 0)
      addError(
        getActualFileCurrencyError(
          answers.fileCurrency,
          mismatched.map((source) => source.label),
        ),
      )
  }

  const { rows, skippedRows, writtenCategorySources, cutNoteCount, cutNoteRows } = buildRows(
    journal,
    accountCurrencies,
    answers.currencies,
  )
  // A budget can track a category no row uses, which still needs an answer the commit can take
  const mappedCategories = journal.categories.filter(
    (source) => writtenCategorySources.has(source.id) || answers.budgetCategorySources.has(source.id),
  )
  const mappings = buildCategoryMappings(mappedCategories, getCategoryLegSources(journal), answers, addError)
  const categories = mappings.filter((mapping) => writtenCategorySources.has(mapping.source))
  const budgetCategoryMappings = mappings.filter((mapping) => answers.budgetCategorySources.has(mapping.source))

  // Only the tag names answered differently from what the commit would do unasked are sent
  const tags = buildImportTagPayload(answers.tagAnswers, addError, MIGRATE_WORDING)

  if (rows.length === 0) addError(getImportNoRowsError('export', MIGRATE_WORDING))

  const writtenSources = {
    accounts: new Set(accounts.map((mapping) => mapping.source)),
    categories: writtenCategorySources,
  }
  const payload = errors.length === 0 ? { accounts, categories, tags, rows } : null
  return {
    errors,
    payload,
    currency,
    skippedRows,
    writtenSources,
    archiveAccountSources,
    budgetCategoryMappings,
    cutNoteCount: payload ? cutNoteCount : 0,
    cutNoteRows: payload ? cutNoteRows : [],
  }
}

/**
 * Lists the tags the export's entries carry, which is what the tag step asks about
 *
 * Read from every entry, since which entries the upload leaves out depends on the account answers
 * and the answers about tags cannot wait on those. An answer about a tag only a left-out entry
 * carries is never sent, because only the tags of the rows uploaded travel
 */
export function getActualImportedTags(journal: ActualJournal) {
  return getJournalImportedTags(journal.entries.map((entry) => entry.tags))
}

/**
 * Whether an account the import creates is archived once written: one Actual has closed, unless a
 * row on it is dated after today. Archiving refuses such an account, so it is created open
 */
export function isArchivedWhenCreated(source: ActualAccountSource) {
  return source.closed && !source.hasFutureRows
}

function buildAccountMappings(
  journal: ActualJournal,
  { accountMappings, accountCreateDetails, accountById }: ActualImportAnswers,
  addError: (message: string) => void,
) {
  const accounts: JournalImportPayload['accounts'] = []
  const accountCurrencies = new Map<string, string>()
  const archiveAccountSources: string[] = []
  const labelsByLinkedAccount = new Map<string, string[]>()

  for (const source of journal.accounts) {
    const choice = accountMappings[source.id] ?? ''
    const isCreate = choice === CREATE_ACCOUNT_VALUE

    // An existing account without rows from the file takes nothing, so its answer is kept but neither
    // judged nor sent
    if (choice && !isCreate && source.rowCount === 0) continue

    const built = buildImportAccountMapping(
      {
        source: source.id,
        label: source.label,
        name: source.name,
        choice,
        createDetails: accountCreateDetails[source.id],
        accountById,
        takesRows: source.rowCount > 0,
        refusesGroupAccount: true,
        wording: MIGRATE_WORDING,
        getNameTooLongError: getActualAccountNameTooLongError,
      },
      addError,
    )

    if (!built) continue

    const currency = built.mapping.create?.currency ?? built.account?.currency.toUpperCase()
    if (currency) accountCurrencies.set(source.id, currency)
    if (isCreate && isArchivedWhenCreated(source)) archiveAccountSources.push(source.id)
    if (!isCreate) labelsByLinkedAccount.set(choice, [...(labelsByLinkedAccount.get(choice) ?? []), source.label])
    accounts.push(built.mapping)
  }

  // Two Actual accounts on one Lumina account would turn each transfer between them into two
  // cancelling rows in that account, which the commit refuses
  for (const [accountId, labels] of labelsByLinkedAccount) {
    if (labels.length > 1)
      addError(getActualSharedAccountError(labels, accountById.get(accountId)?.name ?? 'one account'))
  }

  return { accounts, accountCurrencies, archiveAccountSources }
}

// Category sources a transfer between two imported accounts files its budget-side leg under, which
// the commit refuses when mapped to a transfer category that can't record the other account
function getCategoryLegSources(journal: ActualJournal) {
  return new Set(
    journal.entries.flatMap((entry) => (entry.categoryLeg && entry.categorySourceId ? [entry.categorySourceId] : [])),
  )
}

function buildCategoryMappings(
  sources: ActualCategorySource[],
  categoryLegSources: ReadonlySet<string>,
  { categoryMappings, categoryCreateKinds, categoryRenames, categoryById }: ActualImportAnswers,
  addError: (message: string) => void,
) {
  const categories: JournalImportPayload['categories'] = []
  const createdByKey = new Map<string, { label: string; kind: ImportCategoryKind }>()

  for (const source of sources) {
    const built = buildImportCategoryMapping(
      {
        source: source.id,
        label: source.label,
        createName: source.createName,
        choice: categoryMappings[source.id] ?? '',
        createKind: categoryCreateKinds[source.id],
        rename: categoryRenames[source.id],
        categoryById,
        createdByKey,
        refusesGroupCategory: true,
        wording: MIGRATE_WORDING,
        checkCategory: (category, isNew) => {
          // A transfer stays a transfer only under a category that records the other account, and a
          // payment's budget-side leg under a transfer category has to record it too
          if (source.role === 'transfer' && !canCarryActualTransfer(category))
            return getActualTransferCategoryError(source.label)
          if (categoryLegSources.has(source.id) && category.kind === 'transfer' && !canCarryActualTransfer(category)) {
            return getActualPaymentCategoryError(source.label, category.name)
          }

          // An Actual category name can be longer than a Lumina one
          return isNew && category.name.length > IMPORT_CATEGORY_NAME_MAX_LENGTH
            ? getActualCategoryNameTooLongError(source.label)
            : null
        },
      },
      addError,
    )
    if (built) categories.push(built.mapping)
  }

  return categories
}

/**
 * Writes each entry in its accounts' currency, leaving out one whose amount the currency can't
 * hold. An entry whose account has no currency yet waits for the answer, which the errors report
 */
function buildRows(journal: ActualJournal, accountCurrencies: Map<string, string>, currencies: Currency[]) {
  const rows: JournalImportRow[] = []
  const skippedRows: ActualSkippedRow[] = []
  const writtenCategorySources = new Set<string>()
  const cutNoteRows: ActualSkippedRow[] = []
  let cutNoteCount = 0
  const accountName = new Map(journal.accounts.map((account) => [account.id, account.name]))

  for (const entry of journal.entries) {
    const accountId = entry.sourceAccountId ?? entry.destinationAccountId
    const currency = accountId ? accountCurrencies.get(accountId) : undefined
    const exponent = currency ? findCurrencyExponent(currencies, currency) : null
    if (!currency || exponent === null) continue

    const amount = formatScaledAmount(entry.amount, ACTUAL_TRANSACTION_DECIMALS, exponent)
    if (amount === null) {
      skippedRows.push(
        describeEntry(entry, accountName, getActualAmountPrecisionReason(formatHundredths(entry.amount), currency)),
      )
      continue
    }

    if (entry.categorySourceId) writtenCategorySources.add(entry.categorySourceId)
    const isDeposit = entry.type === 'deposit'

    // Notes over the limit are cut and the row kept, so the import says which were cut
    const sentNotes = cutNotes(entry.notes)
    if (sentNotes.isCut) {
      cutNoteCount += 1
      cutNoteRows.push(
        describeEntry(entry, accountName, getRowNoteCutReason(getNoteLength(entry.notes), MIGRATE_WORDING)),
      )
    }
    rows.push({
      // The row id only names a row in an error, and the end of a long one is the part's own id. Actual ids
      // are 36 characters, but a split part written by an early Actual version keeps the id
      // `<parent id>/<part id>` it was given then
      journal_id: entry.transactionId.slice(-JOURNAL_ROW_FIELD_MAX_LENGTHS.journalId),
      type: entry.type,
      dt: entry.date,
      amount,
      currency_code: currency,
      foreign_amount: null,
      foreign_currency_code: null,
      description: null,
      source_account: entry.sourceAccountId,
      source_name: isDeposit || entry.categoryLeg === 'destination' ? entry.merchantName : null,
      destination_account: entry.destinationAccountId,
      destination_name: entry.type === 'withdrawal' || entry.categoryLeg === 'source' ? entry.merchantName : null,
      category: entry.categorySourceId,
      category_leg: entry.categoryLeg,
      tag_names: entry.tags,
      notes: sentNotes.notes,
    })
  }

  return { rows, skippedRows, writtenCategorySources, cutNoteCount, cutNoteRows }
}

function describeEntry(entry: ActualJournalEntry, accountName: Map<string, string>, reason: string): ActualSkippedRow {
  const isOutflow = entry.sourceAccountId !== null
  return {
    transactionId: entry.transactionId,
    date: entry.date,
    accountName: accountName.get(entry.sourceAccountId ?? entry.destinationAccountId ?? '') ?? '',
    amount: isOutflow ? -entry.amount : entry.amount,
    merchantName: entry.merchantName,
    categoryName: null,
    notes: entry.notes,
    reason,
  }
}
