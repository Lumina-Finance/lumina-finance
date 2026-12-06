import type { AccountType } from '@/api/accounts'
import type { Category } from '@/api/categories'
import { JOURNAL_NO_CATEGORY_MONEY_IN_SOURCE, JOURNAL_NO_CATEGORY_SOURCE } from '@/api/provider-imports'
import { TRANSACTION_NOTES_MAX_LENGTH } from '@/api/transactions'
import {
  CREATE_CATEGORY_VALUE,
  getRowTooManyTagsReason,
  MAX_IMPORT_TAGS_PER_ROW,
  IMPORT_TAG_NAME_MAX_LENGTH,
  JOURNAL_ROW_FIELD_MAX_LENGTHS,
} from '@/pages/imports/constants'
import type { CsvRow, ImportCategoryKind } from '@/pages/imports/types'
import { cutNotes, getNoteLength, type CutNotes } from '@/pages/imports/utils/cutNotes'
import { findUnnamedSourceCategory, sortImportedCategorySources } from '@/pages/imports/utils/categoryMatching'
import { isGroupResource } from '@/pages/imports/utils/resourceScope'
import {
  FIREFLY_BALANCE_ROW_UNATTACHED_REASON,
  FIREFLY_DEPOSIT_DESTINATION_UNTRACKED_REASON,
  FIREFLY_FALLBACK_ACCOUNT_TYPE,
  FIREFLY_LIABILITY_ACCOUNT_TYPES,
  FIREFLY_LISTED_ACCOUNT_ID_PREFIX,
  FIREFLY_ROLE_ACCOUNT_TYPES,
  FIREFLY_TRANSFER_ENDPOINT_UNTRACKED_REASON,
  FIREFLY_TYPE_DEPOSIT,
  FIREFLY_TYPE_OPENING_BALANCE,
  FIREFLY_TYPE_RECONCILIATION,
  FIREFLY_TYPE_TRANSFER,
  FIREFLY_TYPE_WITHDRAWAL,
  FIREFLY_WITHDRAWAL_SOURCE_UNTRACKED_REASON,
  getFireflySplitTitleLine,
  getFireflyUnsupportedTypeReason,
  isFireflyJournalType,
} from '@/pages/imports/firefly/constants'
import type {
  FireflyAccountDetails,
  FireflyAccountPrefill,
  FireflyAccountSource,
  FireflyAccountSources,
} from '@/pages/imports/firefly/types'
import { toImportMinorUnits } from '@/pages/imports/utils/valueParsers'
import { parseYmd } from '@/utils/date'
import { getFireflyAccountKey, isFireflyTrackedAccountType } from './accountsExport'

/**
 * Extracts the date part of a Firefly III timestamp, empty when unparseable
 *
 * A well-shaped value that is not a real date, like the 31st of February, is
 * unparseable too, so such rows fail here instead of failing the whole
 * import on the backend
 */
export function getFireflyRowDate(value: string) {
  const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})/)
  if (!match || !parseYmd(match[1])) return ''
  return match[1]
}

/**
 * Checks that a journal row carries the fields the import endpoint requires
 */
export function isFireflyRowImportable(row: CsvRow) {
  return getFireflyMissingRequiredFields(row).length === 0
}

/**
 * Names the required identity fields a row is missing, in the plain words
 * the skipped-row reason shows to the user
 */
export function getFireflyMissingRequiredFields(row: CsvRow) {
  const missingFields: string[] = []
  if (!row.journal_id?.trim()) missingFields.push('journal id')
  if (!row.type?.trim()) missingFields.push('type')
  if (!getFireflyRowDate(row.date ?? '')) missingFields.push('date')

  // The foreign amount stands in when the main one cannot be read, so the row lacks an amount only
  // when neither can
  if (!getFireflyRowAmounts(row).main) {
    if (!row.amount?.trim()) missingFields.push('amount')
    if (!readFireflyCurrencyCode(row.currency_code)) missingFields.push('currency')
  }
  return missingFields
}

/** One amount a row states, with the currency it is in */
export interface FireflyCurrencyAmount {
  amount: string
  currencyCode: string
}

/**
 * Reads a row's amount and foreign amount, each kept only with an amount and a three-letter code
 *
 * Firefly III takes custom currency codes of other lengths, such as USDT, which no Lumina account
 * is kept in, so an amount in one can never be the one a row is written with. When the main amount
 * is one of those and the foreign amount is not, the foreign amount takes its place
 *
 * @returns The amount the row is sent with, and the foreign amount beside it, each null when absent
 */
export function getFireflyRowAmounts(row: CsvRow): {
  main: FireflyCurrencyAmount | null
  foreign: FireflyCurrencyAmount | null
} {
  const main = readFireflyCurrencyAmount(row.amount, row.currency_code)
  const foreign = readFireflyCurrencyAmount(row.foreign_amount, row.foreign_currency_code)
  return main ? { main, foreign } : { main: foreign, foreign: null }
}

/**
 * Drops the sign from an amount the export writes, since the import endpoint takes magnitudes and
 * reads the direction from the journal type and the imported side
 */
export function toFireflyUnsignedAmount(amount: string) {
  return amount.replace(/^[+-]/, '')
}

function readFireflyCurrencyAmount(amount: string | undefined, currencyCode: string | undefined) {
  const trimmedAmount = amount?.trim() ?? ''
  const code = readFireflyCurrencyCode(currencyCode)
  return trimmedAmount && code ? { amount: trimmedAmount, currencyCode: code } : null
}

function readFireflyCurrencyCode(value: string | undefined) {
  const code = value?.trim().toUpperCase() ?? ''
  return /^[A-Z]{3}$/.test(code) ? code : ''
}

/**
 * Whether an endpoint is an account the import writes to, which takes a name and a tracked type
 */
function isFireflyTrackedEndpoint(name: string | undefined, type: string | undefined) {
  return Boolean(name?.trim()) && isFireflyTrackedAccountType(type)
}

/**
 * Whether a row is a withdrawal or deposit between an imported account and one outside the import
 *
 * Only such a row is written with a merchant and its own category. A row between two imported
 * accounts is a transfer, and a balance row takes Balance Adjustment
 */
export function isFireflyMerchantRow(row: CsvRow) {
  const journalType = row.type?.trim().toLowerCase() ?? ''
  const isSourceTracked = isFireflyTrackedEndpoint(row.source_name, row.source_type)
  const isDestinationTracked = isFireflyTrackedEndpoint(row.destination_name, row.destination_type)

  if (journalType === FIREFLY_TYPE_WITHDRAWAL) return isSourceTracked && !isDestinationTracked
  if (journalType === FIREFLY_TYPE_DEPOSIT) return isDestinationTracked && !isSourceTracked
  return false
}

/**
 * Gets the category source a row with a merchant is written with: its own category, or for a row with none,
 * (money in, no category) on a deposit and (no category) on a withdrawal, so income isn't filed
 * with the spending
 */
export function getFireflyRowCategorySource(row: CsvRow) {
  const category = row.category?.trim()
  if (category) return category
  return row.type?.trim().toLowerCase() === FIREFLY_TYPE_DEPOSIT
    ? JOURNAL_NO_CATEGORY_MONEY_IN_SOURCE
    : JOURNAL_NO_CATEGORY_SOURCE
}

/**
 * Returns why the backend will skip a row whatever the mappings, or null when it may import
 *
 * Only the endpoint types decide it, walked in the backend's branch order and worded as the
 * backend words it. Uploading such a row would still create the accounts it names, so the browser
 * drops it before upload instead, which leaves every uploaded row with an account it writes to
 */
export function getFireflyRowShapeSkipReason(row: CsvRow): string | null {
  const journalType = row.type?.trim().toLowerCase() ?? ''
  const isSourceTracked = isFireflyTrackedEndpoint(row.source_name, row.source_type)
  const isDestinationTracked = isFireflyTrackedEndpoint(row.destination_name, row.destination_type)

  // A type the importer does not know is refused before the transfer rule below, which would
  // otherwise write it as a transfer whenever both of its endpoints are imported accounts
  if (!isFireflyJournalType(journalType)) return getFireflyUnsupportedTypeReason(row.type?.trim() ?? '')

  if (journalType === FIREFLY_TYPE_OPENING_BALANCE || journalType === FIREFLY_TYPE_RECONCILIATION) {
    return isSourceTracked || isDestinationTracked ? null : FIREFLY_BALANCE_ROW_UNATTACHED_REASON
  }
  if (isSourceTracked && isDestinationTracked) return null

  if (journalType === FIREFLY_TYPE_WITHDRAWAL)
    return isSourceTracked ? null : FIREFLY_WITHDRAWAL_SOURCE_UNTRACKED_REASON
  if (journalType === FIREFLY_TYPE_DEPOSIT)
    return isDestinationTracked ? null : FIREFLY_DEPOSIT_DESTINATION_UNTRACKED_REASON
  return FIREFLY_TRANSFER_ENDPOINT_UNTRACKED_REASON
}

/**
 * Whether the import writes a row with the category it carries, which only an uploaded row with a
 * merchant is. Only these rows need their category matched, and only their categories are created
 */
export function isFireflyCategoryUseRow(row: CsvRow) {
  return isFireflyMerchantRow(row) && isFireflyRowUploadable(row)
}

/** Rows each Firefly III transaction group holds in the export, keyed by group id */
export type FireflySplitGroupSizes = ReadonlyMap<string, number>

/**
 * Counts the rows of every transaction group across the whole export
 *
 * A group of more than one row is a split transaction, while a single journal keeps a group of its
 * own. A row with no group id is left out, so blank cells are never read as one large group
 */
export function getFireflySplitGroupSizes(rows: CsvRow[]): FireflySplitGroupSizes {
  const sizes = new Map<string, number>()
  for (const row of rows) {
    const groupId = row.group_id?.trim()
    if (groupId) sizes.set(groupId, (sizes.get(groupId) ?? 0) + 1)
  }
  return sizes
}

/**
 * Returns the notes a row is sent with, where a split starts with the title of its transaction
 *
 * Firefly III keeps a split's shared title on the group, not on the split, so without it every
 * split would import with only its own description. A title that would take the notes past what
 * a transaction holds is left off, so the title never costs the split any of its own notes
 */
export function getFireflyRowSentNotes(row: CsvRow, groupSizes: FireflySplitGroupSizes): string | null {
  const notes = row.notes?.trim() ?? ''
  const groupId = row.group_id?.trim() ?? ''
  const groupTitle = row.group_title?.trim() ?? ''

  if (groupId && groupTitle && (groupSizes.get(groupId) ?? 0) > 1) {
    const titledNotes = [getFireflySplitTitleLine(groupTitle), notes].filter(Boolean).join('\n')

    // The commit writes the row's description ahead of the notes in the one stored note
    const stored = [row.description?.trim(), titledNotes].filter(Boolean).join('\n')
    if (countCharacters(stored) <= TRANSACTION_NOTES_MAX_LENGTH) return titledNotes
  }
  return notes || null
}

/**
 * Cuts the notes a row is sent with to what a transaction holds, once for the import and the preview of it
 *
 * The commit writes the description ahead of the notes in the one stored note, so it takes its room from them
 */
export function cutFireflyRowNotes(row: CsvRow, groupSizes: FireflySplitGroupSizes): CutNotes {
  return cutNotes(getFireflyRowSentNotes(row, groupSizes), row.description?.trim() || null)
}

/** Counts the characters the stored note of a row holds before the cut, its description included */
export function getFireflyRowNoteLength(row: CsvRow, groupSizes: FireflySplitGroupSizes): number {
  return getNoteLength(getFireflyRowSentNotes(row, groupSizes), row.description?.trim() || null)
}

/**
 * Returns the name a row's merchant is filed under, blank when the export gives none, and
 * null for any other row, which is written with no merchant of its own
 */
export function getFireflyRowMerchantName(row: CsvRow): string | null {
  if (!isFireflyMerchantRow(row)) return null

  const journalType = row.type?.trim().toLowerCase() ?? ''
  const name = journalType === FIREFLY_TYPE_WITHDRAWAL ? row.destination_name : row.source_name
  return name?.trim() ?? ''
}

/**
 * Returns the first tag on a row that is too long for a Lumina tag, or null
 */
export function getFireflyOverlongTag(row: CsvRow): string | null {
  return splitFireflyTags(row.tags ?? '').find((tag) => countCharacters(tag) > IMPORT_TAG_NAME_MAX_LENGTH) ?? null
}

/**
 * Counts a value's characters the way the import endpoint measures its length limits
 *
 * The endpoint counts code points, while a JavaScript string length counts UTF-16 units, which
 * would put an emoji at two characters and drop rows the endpoint takes
 */
export function countCharacters(value: string): number {
  return [...value].length
}

/**
 * Returns why a row holds a value the import endpoint cannot take, or null
 *
 * The server refuses the whole import for any of them, so the row is dropped
 * before upload, as the overlong tag above already is
 */
export function getFireflyRowOverLimitReason(row: CsvRow): string | null {
  const tagCount = splitFireflyTags(row.tags ?? '').length
  if (tagCount > MAX_IMPORT_TAGS_PER_ROW) return getRowTooManyTagsReason(tagCount)

  // Only the amounts the row is sent with are checked, since an amount in a code Lumina cannot
  // hold is left out of the upload
  const { main, foreign } = getFireflyRowAmounts(row)
  const limits = JOURNAL_ROW_FIELD_MAX_LENGTHS
  const fields: [string, string | null | undefined, number][] = [
    ['journal id', row.journal_id, limits.journalId],
    ['amount', main?.amount, limits.amount],
    ['foreign amount', foreign?.amount, limits.amount],
    ['description', row.description, limits.description],

    // Only a row with a merchant is sent with its category and the merchant's name, so a long value
    // on any other row costs nothing
    ['category', isFireflyMerchantRow(row) ? row.category : null, limits.category],
    ['merchant name', getFireflyRowMerchantName(row), limits.merchantName],
  ]
  for (const [field, value, maxLength] of fields) {
    const length = countCharacters(value?.trim() ?? '')
    if (length > maxLength) return getFireflyFieldTooLongReason(field, length, maxLength)
  }

  // Both amounts are sent whichever one a leg uses, and the endpoint takes only plain decimal
  // text, so a malformed amount the row would never use still leaves it out
  for (const amount of [main, foreign]) {
    if (amount && toImportMinorUnits(amount.amount, 0) === 'unreadable') return `Invalid amount "${amount.amount}"`
  }
  return null
}

/**
 * Says a row field is longer than the import endpoint takes
 */
function getFireflyFieldTooLongReason(field: string, length: number, maxLength: number) {
  return `The ${field} is ${length.toLocaleString()} characters, and the migrator takes up to ${maxLength.toLocaleString()}.`
}

/**
 * Whether a row passes the checks the browser makes whatever the mappings, so the upload can
 * carry it. The payload build also leaves out the rows the forecast rules out for the chosen
 * mappings
 *
 * Anything deriving import sources, such as the budget category inference, must gate on this,
 * because a row left out here never needs an account or a category
 */
export function isFireflyRowUploadable(row: CsvRow): boolean {
  return (
    isFireflyRowImportable(row) &&
    getFireflyRowShapeSkipReason(row) === null &&
    getFireflyOverlongTag(row) === null &&
    getFireflyRowOverLimitReason(row) === null
  )
}

/**
 * Keeps the rows the upload sends, the only ones that can create an account or a category
 */
function getFireflyUploadableRows(rows: CsvRow[]) {
  return rows.filter(isFireflyRowUploadable)
}

/**
 * Splits a Firefly III comma-joined tags cell into unique tag names
 */
export function splitFireflyTags(value: string) {
  const tags = value
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
  return Array.from(new Set(tags))
}

/**
 * Gets the accounts the import writes to or creates, each told apart by its Firefly III type as
 * well as its name, since Firefly III lets an asset account and a liability share a name
 *
 * Without the accounts export, an account named only by rows dropped before upload is left out,
 * since the import never writes to it and creating it would leave an empty account behind. With
 * it, every asset account and liability the file lists is included, so accounts without
 * transactions come across too
 *
 * Every mapping, create-new choice and payload row names an account by its id, so the ids only
 * need to hold for one export, and replacing the export starts the mappings over. An account the
 * rows name keeps the id it has without the accounts export, and one only that file lists is
 * numbered on its own, so adding or removing the file never moves a row's account to another id
 *
 * @param rows - Every row of the export
 * @param accountDetails - What the accounts export lists, or null without that file
 */
export function getFireflyAccountSources(
  rows: CsvRow[],
  accountDetails: ReadonlyMap<string, FireflyAccountDetails> | null,
): FireflyAccountSources {
  const endpoints = new Map<string, FireflyAccountEndpoint>()

  const addEndpoint = (name: string | undefined, type: string | undefined) => {
    const trimmedName = name?.trim() ?? ''
    if (!trimmedName || !type || !isFireflyTrackedAccountType(type)) return

    const key = getFireflyAccountKey(trimmedName, type)
    if (!endpoints.has(key)) endpoints.set(key, { name: trimmedName, type: type.trim() })
  }

  for (const row of getFireflyUploadableRows(rows)) {
    addEndpoint(row.source_name, row.source_type)
    addEndpoint(row.destination_name, row.destination_type)
  }

  const byAccount = ([, a]: [string, FireflyAccountEndpoint], [, b]: [string, FireflyAccountEndpoint]) =>
    compareFireflyAccounts(a, b)
  const listedOnly = [...(accountDetails ?? [])].filter(([key]) => !endpoints.has(key))
  const numbered = [
    ...[...endpoints].sort(byAccount).map(([key, account], index) => ({ key, account, id: `account-${index + 1}` })),
    ...listedOnly.sort(byAccount).map(([key, account], index) => ({
      key,
      account,
      id: `${FIREFLY_LISTED_ACCOUNT_ID_PREFIX}${index + 1}`,
    })),
  ]

  const typeCountByName = new Map<string, number>()
  for (const { account } of numbered) {
    typeCountByName.set(account.name, (typeCountByName.get(account.name) ?? 0) + 1)
  }

  const sourceByKey = new Map<string, FireflyAccountSource>()
  const list = numbered.map(({ key, account, id }) => {
    const source = {
      id,
      name: account.name,
      type: account.type,
      label: (typeCountByName.get(account.name) ?? 0) > 1 ? `${account.name} (${account.type})` : account.name,
      details: accountDetails?.get(key) ?? null,
    }
    sourceByKey.set(key, source)
    return source
  })

  return {
    list: list.sort(compareFireflyAccounts),
    find: (name, type) => sourceByKey.get(getFireflyAccountKey(name?.trim() ?? '', type ?? '')) ?? null,
  }
}

interface FireflyAccountEndpoint {
  name: string
  type: string
}

/**
 * Orders accounts by name, then by type for accounts sharing a name
 */
function compareFireflyAccounts(a: FireflyAccountEndpoint, b: FireflyAccountEndpoint) {
  return a.name.localeCompare(b.name) || a.type.localeCompare(b.type)
}

/**
 * Builds create-new type and currency defaults for every tracked account, keyed by source id
 *
 * The accounts export states an account's role and currency, and where it does those win. Otherwise
 * only the uploaded rows vote, the same rows the accounts themselves come from, and an asset
 * account falls back to checking
 *
 * @param rows - Every row of the export
 * @param supportedCurrencyCodes - Every code the app can store an account in. A row stating
 *   anything else is not counted, since the currency control offers only these: prefilling one it
 *   does not offer leaves the box showing its placeholder while the count above the table reads the
 *   row as answered, and the commit then sends the server a currency it refuses
 */
export function buildFireflyAccountPrefills(
  rows: CsvRow[],
  accountSources: FireflyAccountSources,
  supportedCurrencyCodes: Set<string>,
): Record<string, FireflyAccountPrefill> {
  const currencyTallies = new Map<string, Map<string, number>>()
  const overallTally = new Map<string, number>()

  const readSupportedCurrency = (value: string | undefined) => {
    const code = value?.trim().toUpperCase() ?? ''
    return supportedCurrencyCodes.has(code) ? code : ''
  }

  const tallyCurrency = (source: FireflyAccountSource | null, currency: string) => {
    if (!source || !currency) return
    const tally = currencyTallies.get(source.id) ?? new Map<string, number>()
    tally.set(currency, (tally.get(currency) ?? 0) + 1)
    currencyTallies.set(source.id, tally)
  }

  // The account-side currency follows money direction, so withdrawals and
  // transfers vote with the source and deposits vote with the destination,
  // where a transfer destination prefers the foreign currency when present
  for (const row of getFireflyUploadableRows(rows)) {
    const journalType = row.type?.trim().toLowerCase() ?? ''
    const rowCurrency = readSupportedCurrency(row.currency_code)
    if (rowCurrency) overallTally.set(rowCurrency, (overallTally.get(rowCurrency) ?? 0) + 1)

    const source = accountSources.find(row.source_name, row.source_type)
    const destination = accountSources.find(row.destination_name, row.destination_type)

    if (journalType === FIREFLY_TYPE_WITHDRAWAL || journalType === FIREFLY_TYPE_TRANSFER) {
      tallyCurrency(source, rowCurrency)
    }
    if (journalType === FIREFLY_TYPE_DEPOSIT) {
      tallyCurrency(destination, rowCurrency)
    }
    if (journalType === FIREFLY_TYPE_TRANSFER) {
      tallyCurrency(destination, readSupportedCurrency(row.foreign_currency_code) || rowCurrency)
    }
  }

  const fallbackCurrency = getTopTallyValue(overallTally)
  const prefills: Record<string, FireflyAccountPrefill> = {}

  for (const source of accountSources.list) {
    // A currency the export states but the app does not offer is left blank for the user to
    // choose, rather than guessed from the other accounts
    const statedCurrency = source.details?.currencyCode ?? ''
    prefills[source.id] = {
      accountType: getFireflyProposedAccountType(source),
      currency: statedCurrency
        ? readSupportedCurrency(statedCurrency)
        : getTopTallyValue(currencyTallies.get(source.id)) || fallbackCurrency,
    }
  }

  return prefills
}

/**
 * Proposes a Lumina account type, which a liability's type names directly and an asset account's
 * role names when the accounts export gives one
 */
function getFireflyProposedAccountType(source: FireflyAccountSource): AccountType {
  const liabilityType = FIREFLY_LIABILITY_ACCOUNT_TYPES[source.type.toLowerCase()]
  if (liabilityType) return liabilityType
  return FIREFLY_ROLE_ACCOUNT_TYPES[source.details?.role ?? ''] ?? FIREFLY_FALLBACK_ACCOUNT_TYPE
}

/**
 * Picks the most frequent tally value, breaking ties alphabetically
 */
function getTopTallyValue(tally: Map<string, number> | undefined) {
  if (!tally) return ''
  let top = ''
  let topCount = 0

  for (const [value, count] of tally) {
    if (count > topCount || (count === topCount && value < top)) {
      top = value
      topCount = count
    }
  }

  return top
}

/**
 * Gets the sorted distinct category sources of the rows written with their category, including the
 * no-category placeholders for money out and money in when such rows have no category
 *
 * A category carried only by transfers, balance rows or rows dropped before upload is left out,
 * since the import never writes it and every category sent is created
 *
 * @param rows - Every row of the export
 */
export function getFireflyImportedCategories(rows: CsvRow[]): string[] {
  return sortImportedCategorySources(getFireflyCategoryUseRows(rows).map(getFireflyRowCategorySource))
}

/**
 * Keeps the rows the import writes with their own category
 */
function getFireflyCategoryUseRows(rows: CsvRow[]) {
  return rows.filter(isFireflyCategoryUseRow)
}

/**
 * Infers a create kind per category source from majority journal-type usage over the rows written
 * with their category, where withdrawals vote expense, deposits vote income, and ties stay expense
 *
 * @param rows - Every row of the export
 */
export function buildFireflyCategoryKinds(rows: CsvRow[]): Record<string, ImportCategoryKind> {
  const votes = new Map<string, { expense: number; income: number }>()

  for (const row of getFireflyCategoryUseRows(rows)) {
    const journalType = row.type?.trim().toLowerCase() ?? ''

    const source = getFireflyRowCategorySource(row)
    const tally = votes.get(source) ?? { expense: 0, income: 0 }
    if (journalType === FIREFLY_TYPE_WITHDRAWAL) {
      tally.expense += 1
    } else {
      tally.income += 1
    }
    votes.set(source, tally)
  }

  const kinds: Record<string, ImportCategoryKind> = {}
  for (const [source, tally] of votes) {
    kinds[source] = tally.income > tally.expense ? 'income' : 'expense'
  }
  return kinds
}

/**
 * Matches category sources to the user's own or built-in categories by case-insensitive name,
 * preferring the inferred kind on duplicates, and defaults the rest to create
 */
export function inferFireflyCategoryMappings(
  importedCategories: string[],
  explicitMappings: Record<string, string>,
  categories: Category[],
  categoryKinds: Record<string, ImportCategoryKind>,
): Record<string, string> {
  const categoriesByName = new Map<string, Category[]>()
  for (const category of categories) {
    if (isGroupResource(category)) continue
    const key = category.name.trim().toLowerCase()
    const bucket = categoriesByName.get(key) ?? []
    bucket.push(category)
    categoriesByName.set(key, bucket)
  }

  const next: Record<string, string> = {}
  for (const source of importedCategories) {
    if (explicitMappings[source]) {
      next[source] = explicitMappings[source]
      continue
    }

    // Rows without a category have no name to match on, so they fall to the seeded category for
    // their direction rather than inventing a category of their own
    const system = findUnnamedSourceCategory(source, categories)
    if (system !== undefined) {
      next[source] = system ? system.id : CREATE_CATEGORY_VALUE
      continue
    }

    const matches = categoriesByName.get(source.trim().toLowerCase()) ?? []
    const match = matches.find((category) => category.kind === categoryKinds[source]) ?? matches[0]
    next[source] = match ? match.id : CREATE_CATEGORY_VALUE
  }

  return next
}
