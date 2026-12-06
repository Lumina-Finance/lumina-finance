/**
 * Tests the limits the importer checks before anything is uploaded: what one row may carry, named
 * against its row number, and how many distinct values a whole import may declare
 */
import { describe, expect, it } from 'vitest'
import type { AccountsOverview } from '@/api/accounts'
import type { Category } from '@/api/categories'
import type { Currency } from '@/api/currency'
import { TRANSACTION_NOTES_MAX_LENGTH } from '@/api/transactions'
import {
  EMPTY_COLUMN_MAP,
  getRowTooManyTagsReason,
  getTooManyMappingsError,
  IMPORT_TAG_NAME_MAX_LENGTH,
  MAX_IMPORT_MAPPINGS,
  MAX_IMPORT_TAGS_PER_ROW,
  getRowNoteCutReason,
} from '@/pages/imports/constants'
import type { CsvRow, ImportFileDraft } from '@/pages/imports/types'
import { buildTransactionImportPayload, WHOLE_FILE_DATE_RANGE } from '@/pages/imports/utils'

const CURRENCIES: Currency[] = [{ id: 'CAD', name: 'Canadian Dollar', symbol: '$', minor_unit_exponent: 2 }]

const CATEGORY: Category = {
  id: 'category-1',
  group_id: null,
  owner_id: null,
  name: 'Groceries',
  kind: 'expense',
  icon: null,
  is_system: false,
  created_at: '2026-01-01T00:00:00Z',
}

const ACCOUNT = { id: 'account-1', name: 'Chequing', currency: 'CAD', can_write: true } as AccountsOverview
const HEADERS = ['Date', 'Category', 'Amount', 'Notes', 'Tags']

/**
 * Builds a commit payload for one row carrying the given notes and tag cell, then one row for each
 * further tag cell
 */
function build(notes: string, tags: string, ...laterTags: string[]) {
  const rows: CsvRow[] = [
    {
      Date: '2026-04-10',
      Category: 'Groceries',
      Amount: '-12.34',
      Notes: notes,
      Tags: tags,
    },
    ...laterTags.map((cell) => ({
      Date: '2026-04-10',
      Category: 'Groceries',
      Amount: '-12.34',
      Notes: '',
      Tags: cell,
    })),
  ]
  const file: ImportFileDraft = {
    id: 'file-1',
    name: 'Chequing.csv',
    size: 512,
    headers: HEADERS,
    hasHeaderRow: true,
    rows,
    error: null,
  }

  return buildTransactionImportPayload({
    accountById: new Map([[ACCOUNT.id, ACCOUNT]]),
    accountCreateCurrencies: {},
    accountCreateInstitutions: {},
    accountCreateTypes: {},
    accountMappings: { 'file-1': ACCOUNT.id },
    accountSources: [{ id: 'file-1', label: 'Chequing.csv', matchText: 'Chequing.csv', isCounterpartyOnly: false }],
    categoryById: new Map([[CATEGORY.id, CATEGORY]]),
    categoryCreateKinds: {},
    categoryMappings: { Groceries: CATEGORY.id },
    categoryTypesBySource: {},
    columnMap: {
      ...EMPTY_COLUMN_MAP,
      dt: 'Date',
      category_id: 'Category',
      amount: 'Amount',
      notes: 'Notes',
      tag_ids: 'Tags',
    },
    columnValidationErrors: {},
    currencies: CURRENCIES,
    dateFormat: 'yearFirst',
    dateRange: WHOLE_FILE_DATE_RANGE,
    directionAnswers: {},
    files: [file],
    importedCategories: ['Groceries'],
  })
}

/**
 * Builds a tag cell holding the given number of tags
 */
function tagCell(count: number) {
  return Array.from({ length: count }, (_, index) => `Tag ${index + 1}`).join(',')
}

describe('cutting a row whose notes are too long', () => {
  it('keeps the row, sends the first characters of its notes and counts the cut', () => {
    const result = build('n'.repeat(TRANSACTION_NOTES_MAX_LENGTH) + 'extra', '')

    expect(result.rowProblems).toEqual([])
    expect(result.payload?.rows).toHaveLength(1)
    expect(result.payload?.rows[0].notes).toBe('n'.repeat(TRANSACTION_NOTES_MAX_LENGTH))
    expect(result.cutNoteCount).toBe(1)
  })

  it('lists the cut row as worth a look, with the note saying why', () => {
    const result = build('n'.repeat(TRANSACTION_NOTES_MAX_LENGTH + 1), '')

    expect(result.rowWarnings.map((warning) => [warning.rowNumber, warning.reason])).toEqual([
      [1, getRowNoteCutReason(TRANSACTION_NOTES_MAX_LENGTH + 1)],
    ])
  })

  it('lists no row as worth a look where none is cut', () => {
    const result = build('n'.repeat(TRANSACTION_NOTES_MAX_LENGTH), '')

    expect(result.rowWarnings).toEqual([])
  })

  it('asks the import rules about the notes it sends', () => {
    const result = build('n'.repeat(TRANSACTION_NOTES_MAX_LENGTH + 1), '')

    expect(result.ruleRows[0].request.note).toBe('n'.repeat(TRANSACTION_NOTES_MAX_LENGTH))
  })

  it('sends notes sitting exactly on the limit whole and counts none cut', () => {
    const notes = 'n'.repeat(TRANSACTION_NOTES_MAX_LENGTH)
    const result = build(notes, '')

    expect(result.payload?.rows[0].notes).toBe(notes)
    expect(result.cutNoteCount).toBe(0)
  })

  it('counts only the rows whose notes were cut', () => {
    const result = build('n'.repeat(TRANSACTION_NOTES_MAX_LENGTH + 1), '', '')

    expect(result.payload?.rows).toHaveLength(2)
    expect(result.cutNoteCount).toBe(1)
  })
})

describe('refusing a row carrying too many tags', () => {
  it('lists the row with its count and the limit', () => {
    const result = build('', tagCell(MAX_IMPORT_TAGS_PER_ROW + 1))

    expect(result.payload).toBeNull()
    expect(result.rowProblems).toHaveLength(1)
    expect(result.rowProblems[0].reason).toBe(getRowTooManyTagsReason(MAX_IMPORT_TAGS_PER_ROW + 1))
  })

  it('accepts a row sitting exactly on the limit', () => {
    expect(build('', tagCell(MAX_IMPORT_TAGS_PER_ROW)).rowProblems).toEqual([])
  })

  // The import keeps one of each name, so a cell repeating three tags eleven times stores three
  // tags. Counting the repeats would refuse a row the import would have written
  it('counts the tags the row will carry rather than the entries in the cell', () => {
    const repeated = Array.from({ length: 11 }, () => 'groceries;food;weekly').join(';')
    const result = build('', repeated)

    expect(result.rowProblems).toEqual([])
    expect(result.payload?.rows[0].tag_names).toEqual(['groceries', 'food', 'weekly'])
  })
})

describe('listing a row whose tag is longer than a tag can be', () => {
  // A tag has one limit however long the cell is, and no answer makes a longer one usable
  it.each([IMPORT_TAG_NAME_MAX_LENGTH + 1, 257, 100_000])(
    'lists a row naming a tag of %i characters, quoting only the start of it',
    (length) => {
      const tag = 't'.repeat(length)
      const result = build('', `Food,${tag}`)

      expect(result.payload).toBeNull()
      expect(result.rowProblems).toHaveLength(1)
      expect(result.rowProblems[0].rowNumber).toBe(1)
      expect(result.rowProblems[0].reason).toBe(`The tag "${'t'.repeat(28)}…" is longer than 64 characters.`)
    },
  )

  it('takes a row whose tag sits exactly on the limit', () => {
    expect(build('', 't'.repeat(IMPORT_TAG_NAME_MAX_LENGTH)).rowProblems).toEqual([])
  })

  it('counts characters rather than UTF-16 units', () => {
    expect(build('', '😀'.repeat(IMPORT_TAG_NAME_MAX_LENGTH)).rowProblems).toEqual([])
  })

  it('still imports the rows with shorter tags', () => {
    const result = build('', 't'.repeat(100_000), 'Food', 'Travel')

    expect(result.rowProblems.map((problem) => problem.rowNumber)).toEqual([1])
    expect(result.payload?.rows.map((row) => row.tag_names)).toEqual([['Food'], ['Travel']])
  })
})

describe('refusing an import declaring more values than it may carry', () => {
  // The count comes off the file itself, so the refusal does not wait for the mapping answers. A
  // user who has to map 1,001 categories by hand before being told the import cannot run has done
  // all of that work for nothing
  it('says so while every category is still unmapped', () => {
    const result = buildWithManyCategories(MAX_IMPORT_MAPPINGS + 1, { mapped: false })

    expect(result.payload).toBeNull()
    expect(result.errors).toContain(getTooManyMappingsError('category', MAX_IMPORT_MAPPINGS + 1))
  })

  it('says so once they are mapped as well', () => {
    const result = buildWithManyCategories(MAX_IMPORT_MAPPINGS + 1, { mapped: true })

    expect(result.payload).toBeNull()
    expect(result.errors).toContain(getTooManyMappingsError('category', MAX_IMPORT_MAPPINGS + 1))
  })

  it('accepts an import sitting exactly on the limit', () => {
    const result = buildWithManyCategories(MAX_IMPORT_MAPPINGS, { mapped: true })

    expect(result.errors).not.toContain(getTooManyMappingsError('category', MAX_IMPORT_MAPPINGS))
  })
})

/**
 * Builds a payload for a file whose category column holds the given number of distinct values
 *
 * Leaving them unmapped is the state a user is in before answering the matching step, which is
 * where the count has to be known
 */
function buildWithManyCategories(count: number, { mapped }: { mapped: boolean }) {
  const sources = Array.from({ length: count }, (_, index) => `Category ${index}`)
  const rows: CsvRow[] = sources.map((source) => ({
    Date: '2026-04-10',
    Category: source,
    Amount: '-12.34',
    Notes: '',
    Tags: '',
  }))
  const file: ImportFileDraft = {
    id: 'file-1',
    name: 'Chequing.csv',
    size: 512,
    headers: HEADERS,
    hasHeaderRow: true,
    rows,
    error: null,
  }

  return buildTransactionImportPayload({
    accountById: new Map([[ACCOUNT.id, ACCOUNT]]),
    accountCreateCurrencies: {},
    accountCreateInstitutions: {},
    accountCreateTypes: {},
    accountMappings: { 'file-1': ACCOUNT.id },
    accountSources: [{ id: 'file-1', label: 'Chequing.csv', matchText: 'Chequing.csv', isCounterpartyOnly: false }],
    categoryById: new Map([[CATEGORY.id, CATEGORY]]),
    categoryCreateKinds: {},
    categoryMappings: mapped ? Object.fromEntries(sources.map((source) => [source, CATEGORY.id])) : {},
    categoryTypesBySource: {},
    columnMap: {
      ...EMPTY_COLUMN_MAP,
      dt: 'Date',
      category_id: 'Category',
      amount: 'Amount',
    },
    columnValidationErrors: {},
    currencies: CURRENCIES,
    dateFormat: 'yearFirst',
    dateRange: WHOLE_FILE_DATE_RANGE,
    directionAnswers: {},
    files: [file],
    importedCategories: sources,
  })
}

/**
 * Builds a payload for a file of one row, with the given tag and merchant answers held by the page
 */
function buildWithAnswers(
  answers: Pick<Parameters<typeof buildTransactionImportPayload>[0], 'tagAnswers' | 'merchantAnswers'>,
) {
  const file: ImportFileDraft = {
    id: 'file-1',
    name: 'Chequing.csv',
    size: 512,
    headers: HEADERS,
    hasHeaderRow: true,
    rows: [{ Date: '2026-04-10', Category: 'Groceries', Amount: '-12.34', Notes: '', Tags: '' }],
    error: null,
  }

  return buildTransactionImportPayload({
    accountById: new Map([[ACCOUNT.id, ACCOUNT]]),
    accountCreateCurrencies: {},
    accountCreateInstitutions: {},
    accountCreateTypes: {},
    accountMappings: { 'file-1': ACCOUNT.id },
    accountSources: [{ id: 'file-1', label: 'Chequing.csv', matchText: 'Chequing.csv', isCounterpartyOnly: false }],
    categoryById: new Map([[CATEGORY.id, CATEGORY]]),
    categoryCreateKinds: {},
    categoryMappings: { Groceries: CATEGORY.id },
    categoryTypesBySource: {},
    columnMap: { ...EMPTY_COLUMN_MAP, dt: 'Date', category_id: 'Category', amount: 'Amount' },
    columnValidationErrors: {},
    currencies: CURRENCIES,
    dateFormat: 'yearFirst',
    dateRange: WHOLE_FILE_DATE_RANGE,
    directionAnswers: {},
    files: [file],
    importedCategories: ['Groceries'],
    ...answers,
  })
}

/** Names the given number of values, such as Tag 0 and Tag 1 */
function nameValues(prefix: string, count: number) {
  return Array.from({ length: count }, (_, index) => `${prefix} ${index}`)
}

describe('refusing an import declaring more tags or merchants than it may carry', () => {
  it.each([MAX_IMPORT_MAPPINGS + 1, MAX_IMPORT_MAPPINGS + 500])(
    'says so for %i different tags, with no payload',
    (count) => {
      const result = buildWithAnswers({
        tagAnswers: {
          importedTags: nameValues('Tag', count),
          matchedTagByKey: new Map(),
          tagMappings: {},
          tagCreateNames: {},
        },
      })

      expect(result.payload).toBeNull()
      expect(result.errors).toContain(getTooManyMappingsError('tag', count))
    },
  )

  it('accepts a file with exactly the most tags an import may carry', () => {
    const result = buildWithAnswers({
      tagAnswers: {
        importedTags: nameValues('Tag', MAX_IMPORT_MAPPINGS),
        matchedTagByKey: new Map(),
        tagMappings: {},
        tagCreateNames: {},
      },
    })

    expect(result.errors).toEqual([])
  })

  it('says so for more different merchants than an import may carry, with no payload', () => {
    const result = buildWithAnswers({
      merchantAnswers: {
        importedMerchants: nameValues('Shop', MAX_IMPORT_MAPPINGS + 1),
        matchedMerchantByKey: new Map(),
        merchantMappings: {},
        merchantCreateNames: {},
      },
    })

    expect(result.payload).toBeNull()
    expect(result.errors).toContain(getTooManyMappingsError('merchant', MAX_IMPORT_MAPPINGS + 1))
  })

  it('accepts a file with exactly the most merchants an import may carry', () => {
    const result = buildWithAnswers({
      merchantAnswers: {
        importedMerchants: nameValues('Shop', MAX_IMPORT_MAPPINGS),
        matchedMerchantByKey: new Map(),
        merchantMappings: {},
        merchantCreateNames: {},
      },
    })

    expect(result.errors).toEqual([])
  })
})
