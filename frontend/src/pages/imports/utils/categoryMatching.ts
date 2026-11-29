import type { Category } from '@/api/categories'
import { JOURNAL_NO_CATEGORY_MONEY_IN_SOURCE, JOURNAL_NO_CATEGORY_SOURCE } from '@/api/provider-imports'
import {
  CREATE_CATEGORY_VALUE,
  CSV_CATEGORY_RENAME_APP_NAME,
  IMPORT_MISCELLANEOUS_CATEGORY_NAME,
  IMPORT_NO_CATEGORY_TRANSFER_SOURCE,
  IMPORT_OTHER_INCOME_CATEGORY_NAME,
  IMPORT_TRANSFER_CATEGORY_NAME,
  LEAVE_FOR_REVIEW_VALUE,
  DEBT_PAYMENT_IMPORT_NOTE,
  getCategoryCreateClashError,
  getCategoryDirectionClashError,
  getImportCategoryRenameHelp,
  getImportCategoryRenameLabel,
  getImportCategoryRenameProposal,
  getImportCategoryRenameRequiredError,
} from '@/pages/imports/constants'
import type {
  ColumnMap,
  ImportAmountDirection,
  ImportCategoryKind,
  ImportCategoryRename,
  ImportFileDraft,
  ImportRowFilter,
} from '@/pages/imports/types'
import { DEBT_PAYMENT_CATEGORY_NAME } from '@/utils/transfers'
import { DEFAULT_IMPORT_AMOUNT_FORMAT, type ImportAmountFormat } from './amountFormats'
import { includeEveryImportRow } from './common'
import { IMPORT_WORDING, type FlowWording } from './flowWording'
import { getImportRowCategorySource, resolveImportAmount } from './columnMapping'

// The seeded category each source standing for rows with no category is matched to, since such rows
// have no name to match on, in the order the category step lists them after every named one
export const SYSTEM_CATEGORY_NAME_BY_UNNAMED_SOURCE: Record<string, string> = {
  [JOURNAL_NO_CATEGORY_SOURCE]: IMPORT_MISCELLANEOUS_CATEGORY_NAME,
  [JOURNAL_NO_CATEGORY_MONEY_IN_SOURCE]: IMPORT_OTHER_INCOME_CATEGORY_NAME,
  [IMPORT_NO_CATEGORY_TRANSFER_SOURCE]: IMPORT_TRANSFER_CATEGORY_NAME,
}

const UNNAMED_CATEGORY_SOURCES = Object.keys(SYSTEM_CATEGORY_NAME_BY_UNNAMED_SOURCE)

/**
 * Sorts the category sources an import lists by name, with those standing for rows with no category
 * last, in the order the category step lists them
 */
export function sortImportedCategorySources(sources: Iterable<string>) {
  const present = new Set(sources)
  const named = [...present]
    .filter((source) => !UNNAMED_CATEGORY_SOURCES.includes(source))
    .sort((a, b) => a.localeCompare(b))
  return [...named, ...UNNAMED_CATEGORY_SOURCES.filter((source) => present.has(source))]
}

/**
 * Gets the seeded category a source standing for rows with no category is matched to, null when the
 * user's list lacks it, or undefined for a source that names a category
 */
export function findUnnamedSourceCategory(source: string, categories: Category[]) {
  const systemName = SYSTEM_CATEGORY_NAME_BY_UNNAMED_SOURCE[source]
  if (!systemName) return undefined
  return categories.find((category) => category.is_system && category.name === systemName) ?? null
}

// How the category step names the rows with no category, by the direction read from each amount
const UNNAMED_SOURCE_LABELS: Record<string, string> = {
  [JOURNAL_NO_CATEGORY_SOURCE]: '(withdrawal, no category)',
  [JOURNAL_NO_CATEGORY_MONEY_IN_SOURCE]: '(deposit, no category)',
}

/**
 * Names a category source in the category step, saying which way the money of rows with no category
 * moves
 */
export function getCategorySourceLabel(source: string) {
  return UNNAMED_SOURCE_LABELS[source] ?? source
}

/**
 * Breaks a cell holding several values into the individual ones, accepting semicolons, commas or
 * pipes as the separator and dropping anything blank
 */
export function splitImportedValues(value: string) {
  return value
    .split(/[;,|]/)
    .map((item) => item.trim())
    .filter(Boolean)
}

/**
 * Reads each imported category name as income or expense by looking at the signs of the amounts
 * filed against it, labelling a name Mixed when both signs appear
 *
 * Rows with an amount of zero or an amount that cannot be read are ignored, since neither says
 * anything about direction, and every name is left blank until an arrangement carrying the amount
 * has been mapped. A row with no category is read under (no category), (money in, no category) or
 * (transfer, no category), the way the commit files it
 *
 * Each row's amount is read the same way the commit reads it, so a file stating its direction
 * outside the amount, in separate columns or in a column of words, is judged on the direction it
 * states rather than left with every category unlabelled or labelled from an unsigned number
 *
 * @param directionAnswers - What each word in a mapped Direction column means, keyed by the folded
 * value. Empty until the user has answered, which leaves every name blank rather than labelling the
 * file from amounts that carry no direction yet
 * @param isRowIncluded - Which rows take part, so a refund dated outside the chosen dates cannot
 * make a category read as Mixed
 */
export function getImportedCategoryTypes(
  files: ImportFileDraft[],
  columnMap: ColumnMap,
  importedCategories: string[],
  directionAnswers: Record<string, ImportAmountDirection>,
  amountFormat: ImportAmountFormat | null = DEFAULT_IMPORT_AMOUNT_FORMAT,
  isRowIncluded: ImportRowFilter = includeEveryImportRow,
) {
  const signsByCategory = new Map<string, Set<'expense' | 'income'>>()
  const amountHeaders = [columnMap.amount, columnMap.amount_out, columnMap.amount_in].filter(Boolean)

  if (amountHeaders.length === 0) {
    return Object.fromEntries(importedCategories.map((category) => [category, '']))
  }

  for (const file of files) {
    if (!amountHeaders.some((header) => file.headers.includes(header))) continue

    for (const row of file.rows.filter(isRowIncluded)) {
      const amount = resolveImportAmount(row, columnMap, directionAnswers, amountFormat).amountReading
      const category = getImportRowCategorySource(row, columnMap, amount)
      if (!amount || amount.isZero) continue

      const signs = signsByCategory.get(category) ?? new Set<'expense' | 'income'>()
      signs.add(amount.sign === 'negative' ? 'expense' : 'income')
      signsByCategory.set(category, signs)
    }
  }

  return Object.fromEntries(
    importedCategories.map((category) => {
      const signs = signsByCategory.get(category)
      if (!signs || signs.size === 0) return [category, '']
      if (signs.size > 1) return [category, 'Mixed']
      return [category, signs.has('expense') ? 'Expense' : 'Income']
    }),
  )
}

/**
 * Drops every match pointing at a category that no longer exists, and says which names lost one
 *
 * The create-new answer is left alone, or a name queued for a new category would be cleared the
 * moment it was answered
 *
 * @param mappings - The matches as stored, before any guess is layered on
 * @param categoryById - Every category the user has
 */
export function dropVanishedCategoryMappings(mappings: Record<string, string>, categoryById: Map<string, Category>) {
  const kept: Record<string, string> = {}
  const clearedSources = new Set<string>()

  for (const [source, choice] of Object.entries(mappings)) {
    const isCategoryId = isExistingCategoryMatch(choice)
    if (isCategoryId && !categoryById.has(choice)) {
      clearedSources.add(source)
      continue
    }

    kept[source] = choice
  }

  return { mappings: kept, clearedSources }
}

/**
 * Lines a map of matches up with the values currently present in the imported files, keeping the
 * matches that still apply, adding blanks for new values and dropping ones that have gone away
 *
 * The original map is returned untouched when nothing needed to change, so re-reading the same files
 * does not restart the work that depends on this map
 */
export function keepCurrentMatchMap(current: Record<string, string>, sources: string[]) {
  let changed = Object.keys(current).length !== sources.length
  const next: Record<string, string> = {}

  for (const source of sources) {
    next[source] = current[source] ?? ''
    if (current[source] !== next[source]) changed = true
  }

  return changed ? next : current
}

/**
 * Guesses which existing category each imported category name belongs to, filling only the names the
 * user has not already matched by hand
 *
 * Matched on the name alone. The direction read from the amounts does not narrow the candidates,
 * because a category's direction does not bound the signs of the rows filed under it: a refund sits
 * in an expense category and a clawback in an income one. Where several categories score equally,
 * the user's own wins over a group's and a group's over one that ships with the app, and a name
 * still tied after that is left unmatched rather than settled by chance
 *
 * Rows with no category have no name to match on, so (no category) goes to the seeded Miscellaneous,
 * (money in, no category) to the seeded Other Income and (transfer, no category) to the seeded
 * Transfer
 */
export function inferCategoryMappings(
  importedCategories: string[],
  current: Record<string, string>,
  categories: Category[],
) {
  const next = { ...keepCurrentMatchMap(current, importedCategories) }

  for (const source of importedCategories) {
    if (next[source]) continue

    const system = findUnnamedSourceCategory(source, categories)
    if (system !== undefined) {
      if (system) next[source] = system.id
      continue
    }

    const match = findBestCategoryNameMatch(source, categories)
    if (match) next[source] = match.id
  }

  return next
}

/**
 * Works out whether a matched category counts as income, an expense or a transfer, taking the kind
 * from the selected category when one exists and otherwise from what the user chose to create
 *
 * Where no existing category is selected and no kind has been chosen for the one to create, the kind
 * read from the signs of the imported amounts is used so the row shows a default instead of nothing
 */
export function getCategoryMatchKind(
  selectedCategoryId: string,
  createKind: ImportCategoryKind | undefined,
  inferredType: string | undefined,
  categoryById: Map<string, Category>,
) {
  if (isExistingCategoryMatch(selectedCategoryId)) {
    return categoryById.get(selectedCategoryId)?.kind ?? ''
  }

  // Rows left for review take their category there, so the answer has no type
  if (selectedCategoryId === LEAVE_FOR_REVIEW_VALUE) return ''

  return createKind ?? getCategoryKindFromTypeLabel(inferredType)
}

/**
 * Reports whether a category selection points at a category that already exists, which is false both
 * when nothing is selected and when the selection is the placeholder standing for a new category
 */
export function isExistingCategoryMatch(value: string) {
  return Boolean(value && value !== CREATE_CATEGORY_VALUE && value !== LEAVE_FOR_REVIEW_VALUE)
}

/**
 * The key a category name is matched under, which is the name trimmed of surrounding spaces with
 * its capitals folded, matching what the commit compares and what the database enforces
 */
export function getCategoryNameKey(name: string) {
  return name.trim().toLowerCase()
}

/**
 * Finds the category a source answered "create new" would actually land on
 *
 * The commit reuses a category of the same name rather than writing a second one, so a row answered
 * create is judged against this rather than against the name in the file. Group categories are left
 * out because the commit does not reuse them: a file naming one still creates a personal category.
 * A user's own category wins over one that ships with the app, which is the order the commit reads
 * its candidates in
 *
 * @param source - The category value as the file spells it
 * @param categories - Every category the user has
 */
export function findReusedImportCategory(source: string, categories: Iterable<Category>) {
  const key = getCategoryNameKey(source)
  let systemMatch: Category | undefined

  for (const category of categories) {
    if (category.group_id || getCategoryNameKey(category.name) !== key) continue
    if (!category.is_system) return category
    systemMatch ??= category
  }

  return systemMatch
}

/**
 * Settles another name for each new category whose own name an existing category holds for another
 * kind, proposing one marked with the app the import comes from unless the user typed their own
 *
 * One name records one kind, so such a category can only be created under a name of its own. A
 * source matched to an existing category, or whose name is free or held for the same kind, keeps its
 * own name and is left out, so switching its type to match sets aside a name typed for it until the
 * type is switched back
 *
 * @param sources - Each category source with the name it is created under when nothing holds it
 * @param typedNames - The names the user typed, kept even when blank so the step can ask for one
 * @param appName - The app the import comes from, as the proposed name carries it
 */
export function getImportCategoryRenames({
  sources,
  mappings,
  kinds,
  typedNames,
  categoryById,
  appName,
}: {
  sources: Array<{ id: string; name: string }>
  mappings: Record<string, string>
  kinds: Record<string, ImportCategoryKind>
  typedNames: Record<string, string>
  categoryById: Map<string, Category>
  appName: string
}) {
  const renames: Record<string, ImportCategoryRename> = {}

  for (const source of sources) {
    if (mappings[source.id] !== CREATE_CATEGORY_VALUE) continue

    const heldBy = findReusedImportCategory(source.name, categoryById.values())
    if (!heldBy || heldBy.kind === kinds[source.id]) continue

    const typed = typedNames[source.id]
    renames[source.id] = {
      name: typed ?? getImportCategoryRenameProposal(source.name, appName),
      sourceName: source.name,
      kind: kinds[source.id],
      heldBy,
      isProposed: typed === undefined,
    }
  }

  return renames
}

/**
 * Settles another name for each new category from a CSV file whose own name an existing category
 * holds for another type
 *
 * A value's type is the one chosen for it, or else the one its amounts read as. A value whose amounts
 * leave its type open has no type to clash yet, so it is offered no new name
 */
export function getCsvCategoryRenames({
  importedCategories,
  mappings,
  createKinds,
  typesBySource,
  typedNames,
  categoryById,
}: {
  importedCategories: string[]
  mappings: Record<string, string>
  createKinds: Record<string, ImportCategoryKind>
  typesBySource: Record<string, string>
  typedNames: Record<string, string>
  categoryById: Map<string, Category>
}) {
  const kinds: Record<string, ImportCategoryKind> = {}
  for (const category of importedCategories) {
    const kind = getCategoryMatchKind('', createKinds[category], typesBySource[category], categoryById)
    if (kind) kinds[category] = kind
  }

  return getImportCategoryRenames({
    sources: Object.keys(kinds).map((category) => ({ id: category, name: category })),
    mappings,
    kinds,
    typedNames,
    categoryById,
    appName: CSV_CATEGORY_RENAME_APP_NAME,
  })
}

/**
 * The field a category row shows in place of its name while a new category needs another name,
 * or nothing while it keeps its own
 *
 * @param label - The source as the row names it
 * @param wording - The words of the page the import runs on. Defaults to the import page's
 */
export function getImportCategoryRenameField(
  label: string,
  rename: ImportCategoryRename | undefined,
  onChange: (name: string) => void,
  wording: FlowWording = IMPORT_WORDING,
) {
  if (rename === undefined) return undefined
  return {
    label: getImportCategoryRenameLabel(label),
    help: getImportCategoryRenameHelp(rename, wording),
    value: rename.name,
    isProposed: rename.isProposed,
    onChange,
  }
}

/**
 * Checks the name an import creates a category under against the user's categories and the
 * ones the same import creates before it, returning what to tell the user, or null when the commit
 * will take it
 *
 * A new category reuses one of the same name, capitals folded, and one name records one kind, so
 * either clash is what the commit would refuse. Caught here instead, where the step can say which
 * category to answer differently
 *
 * @param createdByKey - The new categories already declared, keyed by name, which this one joins
 * when it passes
 */
export function checkImportCategoryCreate({
  label,
  name,
  isRenamed,
  kind,
  categoryById,
  createdByKey,
}: {
  label: string
  name: string
  isRenamed: boolean
  kind: ImportCategoryKind
  categoryById: Map<string, Category>
  createdByKey: Map<string, { label: string; kind: ImportCategoryKind }>
}) {
  if (isRenamed && !name.trim()) return getImportCategoryRenameRequiredError(label)

  const reused = findReusedImportCategory(name, categoryById.values())
  if (reused && reused.kind !== kind) {
    return getCategoryDirectionClashError(isRenamed ? name.trim() : label, reused.name, reused.kind)
  }

  const key = getCategoryNameKey(name)
  const earlier = createdByKey.get(key)
  if (earlier && earlier.kind !== kind) return getCategoryCreateClashError(earlier.label, label)

  createdByKey.set(key, { label, kind })
  return null
}

/** Returns repayment guidance only for the exact system Debt Payment category */
export function getDebtPaymentImportNote(category: Category | undefined) {
  return category?.is_system && category.name === DEBT_PAYMENT_CATEGORY_NAME ? DEBT_PAYMENT_IMPORT_NOTE : null
}

function getCategoryKindFromTypeLabel(categoryType: string | undefined): ImportCategoryKind | '' {
  if (categoryType === 'Transfer') return 'transfer'
  if (categoryType === 'Income') return 'income'
  if (categoryType === 'Expense') return 'expense'
  return ''
}

function findBestCategoryNameMatch(source: string, categories: Category[]) {
  let bestMatch: { category: Category; score: number; scopeRank: number } | null = null
  let tied = false

  for (const category of categories) {
    const score = scoreCategoryNameMatch(source, category.name)
    if (score <= 0) continue

    const scopeRank = getCategoryScopeRank(category)
    if (!bestMatch || score > bestMatch.score) {
      bestMatch = { category, score, scopeRank }
      tied = false
      continue
    }

    if (score < bestMatch.score) continue

    // Two categories can share a name across scopes, since each scope is unique on its own, so the
    // closer one settles it rather than the row being left unanswered
    if (scopeRank < bestMatch.scopeRank) {
      bestMatch = { category, score, scopeRank }
      tied = false
      continue
    }

    if (scopeRank === bestMatch.scopeRank) tied = true
  }

  return bestMatch && !tied ? bestMatch.category : null
}

/**
 * How close a category is to the user, which settles a match two categories score equally on: their
 * own first, then one their group shares, then one that ships with the app
 */
function getCategoryScopeRank(category: Category) {
  if (category.is_system) return 2
  return category.group_id ? 1 : 0
}

function scoreCategoryNameMatch(source: string, categoryName: string) {
  const normalizedSource = normalizeCategoryName(source)
  const normalizedCategory = normalizeCategoryName(categoryName)
  if (!normalizedSource || !normalizedCategory) return 0

  if (normalizedSource === normalizedCategory) return 100

  // Below an exact match rather than equal to it, so a value reading "Pet Care" takes the category
  // spelled that way over one spelled "Petcare". Scored the same, the two would tie and the value
  // would be left unanswered, which is what the direction read off the amounts used to prevent
  const compactSource = normalizedSource.replace(/\s/g, '')
  const compactCategory = normalizedCategory.replace(/\s/g, '')
  if (compactSource === compactCategory) return 95

  const shorterLength = Math.min(normalizedSource.length, normalizedCategory.length)
  if (
    shorterLength >= 4 &&
    (normalizedSource.includes(normalizedCategory) || normalizedCategory.includes(normalizedSource))
  ) {
    return 85
  }

  const sourceTokens = new Set(normalizedSource.split(' '))
  const categoryTokens = new Set(normalizedCategory.split(' '))
  const sharedCount = [...sourceTokens].filter((token) => categoryTokens.has(token)).length
  const smallerTokenCount = Math.min(sourceTokens.size, categoryTokens.size)
  const largerTokenCount = Math.max(sourceTokens.size, categoryTokens.size)

  if (smallerTokenCount >= 2 && sharedCount === smallerTokenCount) return 80
  if (sharedCount / smallerTokenCount >= 0.67 && sharedCount / largerTokenCount >= 0.5) return 70

  return 0
}

function normalizeCategoryName(value: string) {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}
