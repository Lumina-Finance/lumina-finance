/**
 * Tests Firefly III commit payload validation and completed summary formatting
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { AccountsOverview } from '@/api/accounts'
import type { Currency } from '@/api/currency'
import { buildJournalStageBatches } from '@/api/provider-imports'
import { TRANSACTION_NOTES_MAX_LENGTH } from '@/api/transactions'
import type { Category } from '@/api/categories'
import {
  CREATE_ACCOUNT_VALUE,
  CREATE_CATEGORY_VALUE,
  CREATE_TAG_VALUE,
  DEFAULT_CATEGORY_ICON,
  SKIP_TAG_VALUE,
} from '@/pages/imports/constants'
import type { CsvRow, ImportFileDraft } from '@/pages/imports/types'
import {
  buildFireflyAccountPrefills,
  buildFireflyCategoryKinds,
  buildFireflyImportPayload,
  buildFireflyPreviewRows,
  forecastFireflyImport,
  getFireflyAccountSources,
  getFireflyImportedCategories,
  getFireflyImportedTags,
  inferFireflyCategoryMappings,
  isFireflyRowUploadable,
  readFireflyAccountDetails,
  readFireflyCsvFile,
  resolveFireflyRowLegs,
} from '@/pages/imports/firefly/utils'
import { createNameKeyedAccountSources, NO_TAG_ANSWERS, stageFireflyImportAsNew } from './fixtures'

const CHEQUING = { id: 'chequing', name: 'Chequing', can_write: true, is_archived: false } as AccountsOverview
const ARCHIVED = { id: 'old-savings', name: 'Old Savings', can_write: true, is_archived: true } as AccountsOverview
const SHARED = {
  id: 'family-savings',
  name: 'Family Savings',
  can_write: false,
  is_archived: false,
} as AccountsOverview

const ROW: CsvRow = {
  journal_id: '1',
  type: 'Withdrawal',
  date: '2026-06-11 00:00:00',
  amount: '-12.34',
  currency_code: 'CAD',
  foreign_amount: '',
  foreign_currency_code: '',
  description: 'Weekly shop',
  source_name: 'Chequing',
  source_type: 'Asset account',
  destination_name: 'Market',
  destination_type: 'Expense account',
  category: 'Groceries',
  tags: '',
  notes: '',
}

const TRANSACTIONS_FILE = {
  id: 'firefly',
  name: 'transactions.csv',
  size: 128,
  headers: Object.keys(ROW),
  rows: [ROW],
  hasHeaderRow: true,
} as ImportFileDraft

/**
 * Builds the payload for one tracked account mapped to the given account id
 */
function buildWithMapping(accountId: string, accounts: AccountsOverview[], row: CsvRow = ROW) {
  return buildFireflyImportPayload({
    transactionsFile: TRANSACTIONS_FILE,
    skippedRows: new Set(),
    rows: [row],
    accountSources: createNameKeyedAccountSources(['Chequing']),
    accountMappings: { Chequing: accountId },
    accountById: new Map(accounts.map((account) => [account.id, account])),
    accountCreateDetails: {},
    importedCategories: ['Groceries'],
    categoryMappings: { Groceries: 'groceries' },
    categoryCreateKinds: {},
    categoryRenames: {},
    categoryById: new Map(),
  })
}

describe('a Firefly account archived after it was mapped', () => {
  it('refuses the commit and says which source', () => {
    const result = buildWithMapping(ARCHIVED.id, [CHEQUING, ARCHIVED])

    expect(result.payload).toBeNull()
    expect(result.errors).toContain('Choose an account for Chequing that is not archived.')
  })

  it('accepts the same mapping while the account is not archived', () => {
    const result = buildWithMapping(CHEQUING.id, [CHEQUING, ARCHIVED])

    expect(result.errors).not.toContain('Choose an account for Chequing that is not archived.')
    expect(result.payload?.accounts).toEqual([{ source: 'Chequing', account_id: CHEQUING.id }])
  })
})

// Every Firefly source takes rows, and the API writes rows only where the user can write
describe('a Firefly account the user can only read', () => {
  it('refuses the commit and says which source', () => {
    const result = buildWithMapping(SHARED.id, [CHEQUING, SHARED])

    expect(result.payload).toBeNull()
    expect(result.errors).toContain('Choose an account for Chequing that you can write to.')
  })
})

// Imports write the user's own records, so an answer naming a group's account or category, such as
// one given before the list changed, is refused before upload rather than by the server
describe('a Firefly answer naming a group account or category', () => {
  it('refuses a group account and says which source', () => {
    const familyChequing = { ...CHEQUING, id: 'family-chequing', group_id: 'family' } as AccountsOverview
    const result = buildWithMapping(familyChequing.id, [familyChequing])

    expect(result.payload).toBeNull()
    expect(result.errors).toContain(
      "Link Chequing to one of your own accounts or a new one. Migrations don't write to group accounts.",
    )
  })

  it('refuses a group category and says which source', () => {
    const familyGroceries = {
      id: 'family-groceries',
      name: 'Groceries',
      kind: 'expense',
      group_id: 'family',
    } as Category
    const result = buildFireflyImportPayload({
      transactionsFile: TRANSACTIONS_FILE,
      skippedRows: new Set(),
      rows: [ROW],
      accountSources: createNameKeyedAccountSources(['Chequing']),
      accountMappings: { Chequing: CHEQUING.id },
      accountById: new Map([[CHEQUING.id, CHEQUING]]),
      accountCreateDetails: {},
      importedCategories: ['Groceries'],
      categoryMappings: { Groceries: familyGroceries.id },
      categoryCreateKinds: {},
      categoryRenames: {},
      categoryById: new Map([[familyGroceries.id, familyGroceries]]),
    })

    expect(result.payload).toBeNull()
    expect(result.errors).toContain(
      "Match Groceries to one of your own categories or a built-in one. Migrations don't use group categories.",
    )
  })
})

describe('Firefly amount payloads', () => {
  // The endpoint takes the one canonical form of each value and reads direction from the type
  it('sends a lowercased type and unsigned amounts, trimmed without changing their digits', () => {
    const result = buildWithMapping(CHEQUING.id, [CHEQUING], {
      ...ROW,
      amount: ' \t-1234.5600\n',
      foreign_amount: '\ufeff-100.99\u00a0',
      foreign_currency_code: 'USD',
    })

    expect(result.errors).toEqual([])
    expect(result.payload?.rows[0]).toMatchObject({
      type: 'withdrawal',
      amount: '1234.5600',
      foreign_amount: '100.99',
    })
  })
})

describe('a Firefly export with no uploadable rows', () => {
  it('refuses the commit with the export-specific message', () => {
    const result = buildFireflyImportPayload({
      transactionsFile: TRANSACTIONS_FILE,
      skippedRows: new Set(),
      rows: [],
      accountSources: createNameKeyedAccountSources([]),
      accountMappings: {},
      accountById: new Map(),
      accountCreateDetails: {},
      importedCategories: [],
      categoryMappings: {},
      categoryCreateKinds: {},
      categoryRenames: {},
      categoryById: new Map(),
    })

    expect(result.errors).toEqual(['This export has no transaction rows to migrate.'])
    expect(result.payload).toBeNull()
  })
})

describe('Firefly sources used only by skipped rows', () => {
  it('are left out of the sources the uploaded rows write to', () => {
    const walletRow = { ...ROW, journal_id: '2', source_name: 'Wallet', category: 'Travel' }
    const result = buildFireflyImportPayload({
      transactionsFile: TRANSACTIONS_FILE,
      skippedRows: new Set([walletRow]),
      rows: [ROW, walletRow],
      accountSources: createNameKeyedAccountSources(['Chequing', 'Wallet']),
      accountMappings: { Chequing: CREATE_ACCOUNT_VALUE, Wallet: CREATE_ACCOUNT_VALUE },
      accountById: new Map(),
      accountCreateDetails: {},
      importedCategories: ['Groceries', 'Travel'],
      categoryMappings: { Groceries: CREATE_CATEGORY_VALUE, Travel: CREATE_CATEGORY_VALUE },
      categoryCreateKinds: {},
      categoryRenames: {},
      categoryById: new Map(),
    })

    expect([...result.writtenSources.accounts]).toEqual(['Chequing'])
    expect([...result.writtenSources.categories]).toEqual(['Groceries'])
  })
})

describe('Firefly account mapping completeness', () => {
  const rows = [
    { ...ROW, journal_id: '1', source_name: 'Everyday Chequing' },
    { ...ROW, journal_id: '2', source_name: 'Everyday Chequing Card One', amount: '-56.78' },
  ]
  const accountSources = createNameKeyedAccountSources(['Everyday Chequing', 'Everyday Chequing Card One'])

  it('lists every unresolved tracked account and refuses the payload', () => {
    const result = buildFireflyImportPayload({
      transactionsFile: TRANSACTIONS_FILE,
      skippedRows: new Set(),
      rows,
      accountSources,
      accountMappings: {},
      accountById: new Map([[CHEQUING.id, CHEQUING]]),
      accountCreateDetails: {},
      importedCategories: ['Groceries'],
      categoryMappings: { Groceries: 'groceries' },
      categoryCreateKinds: {},
      categoryRenames: {},
      categoryById: new Map(),
    })

    expect(result.errors).toEqual([
      'Choose an account for Everyday Chequing.',
      'Choose an account for Everyday Chequing Card One.',
    ])
    expect(result.payload).toBeNull()
  })

  it('accepts deliberate mappings from both tracked names to the same account', () => {
    const result = buildFireflyImportPayload({
      transactionsFile: TRANSACTIONS_FILE,
      skippedRows: new Set(),
      rows,
      accountSources,
      accountMappings: {
        'Everyday Chequing': CHEQUING.id,
        'Everyday Chequing Card One': CHEQUING.id,
      },
      accountById: new Map([[CHEQUING.id, CHEQUING]]),
      accountCreateDetails: {},
      importedCategories: ['Groceries'],
      categoryMappings: { Groceries: 'groceries' },
      categoryCreateKinds: {},
      categoryRenames: {},
      categoryById: new Map(),
    })

    expect(result.errors).toEqual([])
    expect(result.payload?.accounts).toEqual([
      { source: 'Everyday Chequing', account_id: CHEQUING.id },
      { source: 'Everyday Chequing Card One', account_id: CHEQUING.id },
    ])
    expect(result.payload?.rows).toHaveLength(2)
  })
})

describe('a Firefly account name longer than a new account takes', () => {
  const createRows = (name: string) => [{ ...ROW, source_name: name }]
  const buildForName = (name: string, choice: string) => {
    const rows = createRows(name)
    const accountSources = getFireflyAccountSources(rows, null)
    return buildFireflyImportPayload({
      transactionsFile: TRANSACTIONS_FILE,
      skippedRows: new Set(),
      rows,
      accountSources,
      accountMappings: { 'account-1': choice },
      accountById: new Map([[CHEQUING.id, CHEQUING]]),
      accountCreateDetails: { 'account-1': { accountType: 'checking', currency: 'CAD', institutionId: '' } },
      importedCategories: ['Groceries'],
      categoryMappings: { Groceries: 'groceries' },
      categoryCreateKinds: {},
      categoryRenames: {},
      categoryById: new Map(),
    })
  }

  it('creates an account under a name of 256 characters', () => {
    const name = 'A'.repeat(256)

    expect(buildForName(name, CREATE_ACCOUNT_VALUE).payload?.accounts[0]).toMatchObject({ create: { name } })
  })

  it('asks for an existing account in place of creating one named with 257 characters', () => {
    const name = 'A'.repeat(257)

    const result = buildForName(name, CREATE_ACCOUNT_VALUE)

    expect(result.payload).toBeNull()
    expect(result.errors).toEqual([
      `A new account can't be created for "${'A'.repeat(40)}…": its name has 257 characters, and an account name holds at most 256. Map it to an existing account instead.`,
    ])
  })

  it('imports into the existing account the long name is mapped to', () => {
    const result = buildForName('A'.repeat(257), CHEQUING.id)

    expect(result.errors).toEqual([])
    expect(result.payload?.accounts).toEqual([{ source: 'account-1', account_id: CHEQUING.id }])
    expect(result.payload?.rows[0].source_account).toBe('account-1')
  })
})

describe('a Firefly asset account and loan sharing a name', () => {
  const CURRENCIES: Currency[] = [{ id: 'CAD', name: 'Canadian Dollar', symbol: '$', minor_unit_exponent: 2 }]
  // Firefly III writes an asset's opening balance into the account and a loan's out of it
  const openingBalance: CsvRow = {
    ...ROW,
    journal_id: '1',
    type: 'Opening balance',
    amount: '1000.00',
    description: 'Initial balance for "Car"',
    source_name: 'Initial balance for "Car"',
    source_type: 'Initial balance account',
    destination_name: 'Car',
    destination_type: 'Asset account',
    category: '',
  }
  const loanOpeningBalance: CsvRow = {
    ...openingBalance,
    journal_id: '2',
    amount: '-5000.00',
    source_name: 'Car',
    source_type: 'Loan',
    destination_name: 'Initial balance for "Car"',
    destination_type: 'Liability credit account',
  }
  const savingsTransfer: CsvRow = {
    ...ROW,
    journal_id: '3',
    type: 'Transfer',
    amount: '100.00',
    description: 'To savings',
    source_name: 'Car',
    destination_name: 'Savings',
    destination_type: 'Asset account',
    category: '',
  }

  // An upload batch holds at most 5,000 rows and 650 KB, so the payment lands in a later batch than
  // the one that creates both accounts
  const shopping = Array.from({ length: 5000 }, (_, index) => ({
    ...ROW,
    journal_id: String(index + 10),
    source_name: 'Car',
  }))
  const payment: CsvRow = {
    ...ROW,
    journal_id: '9',
    type: 'Withdrawal',
    amount: '-385.00',
    description: 'Car payment',
    source_name: 'Car',
    destination_name: 'Car',
    destination_type: 'Loan',
    category: '',
  }
  const rows = [openingBalance, loanOpeningBalance, savingsTransfer, ...shopping, payment]
  const accountSources = getFireflyAccountSources(rows, null)
  const [asset, loan, savings] = accountSources.list
  const prefills = buildFireflyAccountPrefills(rows, accountSources, new Set(['CAD']))
  const accountCreateDetails = Object.fromEntries(
    accountSources.list.map((source) => [source.id, { ...prefills[source.id], institutionId: '' }]),
  )
  const accountMappings = {
    [asset.id]: CREATE_ACCOUNT_VALUE,
    [loan.id]: CREATE_ACCOUNT_VALUE,
    [savings.id]: CREATE_ACCOUNT_VALUE,
  }

  it('asks about each account under a label naming its type', () => {
    expect(accountSources.list.map(({ name, label }) => ({ name, label }))).toEqual([
      { name: 'Car', label: 'Car (Asset account)' },
      { name: 'Car', label: 'Car (Loan)' },
      { name: 'Savings', label: 'Savings' },
    ])
    expect([prefills[asset.id].accountType, prefills[loan.id].accountType]).toEqual(['checking', 'loan'])
  })

  it('names each unanswered account by its label', () => {
    const result = buildFireflyImportPayload({
      transactionsFile: TRANSACTIONS_FILE,
      skippedRows: new Set(),
      rows,
      accountSources,
      accountMappings: {},
      accountById: new Map(),
      accountCreateDetails,
      importedCategories: ['(no category)', 'Groceries'],
      categoryMappings: { '(no category)': 'misc', Groceries: 'groceries' },
      categoryCreateKinds: {},
      categoryRenames: {},
      categoryById: new Map(),
    })

    expect(result.errors).toEqual([
      'Choose an account for Car (Asset account).',
      'Choose an account for Car (Loan).',
      'Choose an account for Savings.',
    ])
  })

  it('predicts the payment between them as a transfer', () => {
    const resolution = resolveFireflyRowLegs(payment, {
      accountSources,
      accountById: new Map(),
      accountMappings,
      accountCreateDetails,
      institutionById: new Map(),
      categoryById: new Map(),
      categoryMappings: {},
      categoryCreateKinds: {},
      categoryRenames: {},
      transferCategory: undefined,
      balanceAdjustmentCategory: undefined,
      currencies: CURRENCIES,
    })

    expect(resolution.legs?.map((leg) => leg.amount)).toEqual([-38500, 38500])
  })

  it('creates two accounts and sends the payment between them in a later batch', async () => {
    const result = buildFireflyImportPayload({
      transactionsFile: TRANSACTIONS_FILE,
      skippedRows: new Set(),
      rows,
      accountSources,
      accountMappings,
      accountById: new Map(),
      accountCreateDetails,
      importedCategories: ['(no category)', 'Groceries'],
      categoryMappings: { '(no category)': 'misc', Groceries: 'groceries' },
      categoryCreateKinds: {},
      categoryRenames: {},
      categoryById: new Map(),
    })
    expect(result.errors).toEqual([])

    // Nothing is created until the commit, so every batch carries the create mappings its rows need
    const batches = await buildJournalStageBatches(result.payload!)
    const lastBatch = batches[batches.length - 1]
    expect(batches.length).toBeGreaterThan(1)
    expect(batches.map((batch) => batch.start_row_index)).toEqual(
      batches.map((_, index) => batches.slice(0, index).reduce((count, batch) => count + batch.rows.length, 0)),
    )
    expect(batches[0].accounts).toEqual([
      { source: asset.id, create: { name: 'Car', account_type: 'checking', currency: 'CAD', institution_id: null } },
      { source: loan.id, create: { name: 'Car', account_type: 'loan', currency: 'CAD', institution_id: null } },
      {
        source: savings.id,
        create: { name: 'Savings', account_type: 'checking', currency: 'CAD', institution_id: null },
      },
    ])
    expect(lastBatch.accounts).toEqual([
      { source: asset.id, create: { name: 'Car', account_type: 'checking', currency: 'CAD', institution_id: null } },
      { source: loan.id, create: { name: 'Car', account_type: 'loan', currency: 'CAD', institution_id: null } },
    ])
    expect(lastBatch.rows.find((row) => row.journal_id === '9')).toMatchObject({
      source_account: asset.id,
      source_name: null,
      destination_account: loan.id,
      destination_name: null,
    })
    expect(lastBatch.rows.find((row) => row.journal_id === '5009')).toMatchObject({
      source_account: asset.id,
      source_name: null,
      destination_account: null,
      destination_name: 'Market',
    })
  })
})

describe('the Firefly row values the payload sends', () => {
  const build = (row: CsvRow, categoryOverrides: Partial<Parameters<typeof buildFireflyImportPayload>[0]> = {}) =>
    buildFireflyImportPayload({
      transactionsFile: TRANSACTIONS_FILE,
      skippedRows: new Set(),
      rows: [row],
      accountSources: createNameKeyedAccountSources(['Chequing']),
      accountMappings: { Chequing: CHEQUING.id },
      accountById: new Map([[CHEQUING.id, CHEQUING]]),
      accountCreateDetails: {},
      importedCategories: ['Groceries'],
      categoryMappings: { Groceries: 'groceries' },
      categoryCreateKinds: {},
      categoryRenames: {},
      categoryById: new Map(),
      ...categoryOverrides,
    })

  // The name of an endpoint the import never writes is left out, so its length cannot fail the batch
  it('sends only the endpoint name that becomes the merchant', () => {
    const initialBalanceName = `Initial balance for "${'C'.repeat(300)}"`
    const openingBalance: CsvRow = {
      ...ROW,
      type: 'Opening balance',
      source_name: initialBalanceName,
      source_type: 'Initial balance account',
      destination_name: 'Chequing',
      destination_type: 'Asset account',
    }

    const salary: CsvRow = {
      ...ROW,
      type: 'Deposit',
      amount: '2500.00',
      source_name: 'Employer',
      source_type: 'Revenue account',
      destination_name: 'Chequing',
      destination_type: 'Asset account',
    }

    expect(build(ROW).payload?.rows[0]).toMatchObject({ source_name: null, destination_name: 'Market' })
    expect(build(salary).payload?.rows[0]).toMatchObject({ source_name: 'Employer', destination_name: null })
    expect(build(openingBalance).payload?.rows[0]).toMatchObject({ source_name: null, destination_name: null })
  })

  it('sends the foreign amount in place of a main amount in a code Lumina cannot hold', () => {
    const row = { ...ROW, currency_code: 'USDT', foreign_amount: '-16.80', foreign_currency_code: 'cad' }

    expect(build(row).payload?.rows[0]).toMatchObject({
      amount: '16.80',
      currency_code: 'CAD',
      foreign_amount: null,
      foreign_currency_code: null,
    })
  })

  it('leaves out a foreign amount in a code Lumina cannot hold', () => {
    const row = { ...ROW, foreign_amount: '-9.10', foreign_currency_code: 'USDT' }

    expect(build(row).payload?.rows[0]).toMatchObject({
      amount: '12.34',
      currency_code: 'CAD',
      foreign_amount: null,
      foreign_currency_code: null,
    })
  })

  it('refuses a new category whose name an existing one holds for the other direction', () => {
    const incomeGroceries = {
      id: 'groceries',
      name: 'groceries',
      kind: 'income',
      group_id: null,
      is_system: false,
    } as Category

    const result = build(ROW, {
      categoryMappings: { Groceries: CREATE_CATEGORY_VALUE },
      categoryCreateKinds: { Groceries: 'expense' },
      categoryRenames: {},
      categoryById: new Map([[incomeGroceries.id, incomeGroceries]]),
    })

    expect(result.payload).toBeNull()
    expect(result.errors).toEqual([
      'groceries is already an income category, so Groceries cannot be created with another type. Match it to groceries, or set its type to Income.',
    ])
  })

  describe('a new category renamed because another kind holds its name', () => {
    const incomeGroceries = {
      id: 'groceries',
      name: 'Groceries',
      kind: 'income',
      group_id: null,
      is_system: false,
    } as Category
    const buildRenamed = (name: string, overrides: Partial<Parameters<typeof buildFireflyImportPayload>[0]> = {}) =>
      build(ROW, {
        categoryMappings: { Groceries: CREATE_CATEGORY_VALUE },
        categoryCreateKinds: { Groceries: 'expense' },
        categoryRenames: {
          Groceries: { name, sourceName: 'Groceries', kind: 'expense', heldBy: incomeGroceries, isProposed: false },
        },
        categoryById: new Map([[incomeGroceries.id, incomeGroceries]]),
        ...overrides,
      })

    it('is created under its new name', () => {
      const result = buildRenamed(' Groceries (Firefly III) ')

      expect(result.errors).toEqual([])
      expect(result.payload?.categories).toEqual([
        {
          source: 'Groceries',
          create: { name: 'Groceries (Firefly III)', kind: 'expense', icon: DEFAULT_CATEGORY_ICON },
        },
      ])
    })

    it('refuses a new name an existing category holds for the other direction', () => {
      const salary = { id: 'salary', name: 'Salary', kind: 'income', group_id: null, is_system: false } as Category

      const result = buildRenamed(' salary ', {
        categoryById: new Map([
          [incomeGroceries.id, incomeGroceries],
          [salary.id, salary],
        ]),
      })

      expect(result.errors).toEqual([
        'Salary is already an income category, so salary cannot be created with another type. Match it to Salary, or set its type to Income.',
      ])
    })

    // The new name is checked as the commit reads it, against the other categories the import creates
    it('refuses a new name another new category holds for the other direction', () => {
      const deposit: CsvRow = {
        ...ROW,
        journal_id: '2',
        type: 'Deposit',
        amount: '80.00',
        source_name: 'Employer',
        source_type: 'Revenue account',
        destination_name: 'Chequing',
        destination_type: 'Asset account',
        category: 'Food',
      }

      const result = buildRenamed('food', {
        rows: [ROW, deposit],
        importedCategories: ['Food', 'Groceries'],
        categoryMappings: { Food: CREATE_CATEGORY_VALUE, Groceries: CREATE_CATEGORY_VALUE },
        categoryCreateKinds: { Food: 'income', Groceries: 'expense' },
      })

      expect(result.errors).toEqual([
        'Food and Groceries would be created as one category, so they need the same type.',
      ])
    })
  })

  // A refund filed as ROAD TRIPS and spending filed as Road Trips each default to a new category
  // of the type their rows vote for, which the backend would fold into one
  it('refuses two new categories that differ only in capitals and are given different types', () => {
    const rows: CsvRow[] = [
      { ...ROW, category: 'Road Trips' },
      {
        ...ROW,
        journal_id: '2',
        type: 'Deposit',
        amount: '80.00',
        source_name: 'Airline',
        source_type: 'Revenue account',
        destination_name: 'Chequing',
        destination_type: 'Asset account',
        category: 'ROAD TRIPS',
      },
    ]
    const importedCategories = getFireflyImportedCategories(rows)
    const categoryCreateKinds = buildFireflyCategoryKinds(rows)

    const result = build(ROW, {
      rows,
      importedCategories,
      categoryMappings: inferFireflyCategoryMappings(importedCategories, {}, [], categoryCreateKinds),
      categoryCreateKinds,
      categoryRenames: {},
    })

    expect(result.payload).toBeNull()
    expect(result.errors).toEqual([
      'Road Trips and ROAD TRIPS would be created as one category, so they need the same type.',
    ])
  })
})

// Rows from a real Firefly III 6.7.3 export: a two-way split, a transfer carrying a category, a loan
// payment with no category, and an opening balance
describe('a real Firefly III export with splits, transfers and balance rows', () => {
  const CURRENCIES: Currency[] = [{ id: 'EUR', name: 'Euro', symbol: '€', minor_unit_exponent: 2 }]
  const readExport = () =>
    readFireflyCsvFile(
      new File(
        [readFileSync(new URL('../fixtures/split-and-transfers.csv', import.meta.url), 'utf8')],
        'transactions.csv',
      ),
      'transactions',
      new Set(['EUR']),
    )

  const stage = (transactionsFile: ImportFileDraft, rows: CsvRow[]) =>
    stageFireflyImportAsNew(transactionsFile, rows, CURRENCIES)

  it('creates only the categories and accounts the import writes to', async () => {
    const draft = await readExport()
    const openingBalance = draft.rows.find((row) => row.type === 'Opening balance')!
    const rows = [
      ...draft.rows,

      // A category on a balance row is never written, since the row takes Balance Adjustment
      { ...openingBalance, group_id: '40', journal_id: '40', category: 'Starting funds' },

      // A Liability credit is a type the importer skips, so its liability is never written to
      {
        ...openingBalance,
        group_id: '41',
        journal_id: '41',
        type: 'Liability credit',
        description: 'Liability credit for "Mortgage"',
        source_name: 'Liability credit for "Mortgage"',
        source_type: 'Liability credit account',
        destination_name: 'Mortgage',
        destination_type: 'Mortgage',
      },
    ]

    const { options, importedCategories, payload } = stage(draft, rows)

    // Savings plan is carried only by the transfer, and the loan payment is a transfer too
    expect(importedCategories).toEqual(['Groceries', 'Household', '(no category)'])
    expect(payload.categories.map((mapping) => mapping.source)).toEqual(importedCategories)
    expect(options.accountSources.list.map((source) => source.name)).toEqual(['Car Loan', 'Checking', 'Savings'])

    const forecast = forecastFireflyImport(rows, { fileId: draft.id, ...options })
    expect(forecast.skippedRows.map((row) => row.journalId)).toEqual(['41'])
    expect(payload.rows.map((row) => row.journal_id)).not.toContain('41')
    expect(payload.rows.find((row) => row.journal_id === '7')?.category).toBeNull()
  })

  // The server refuses the whole import on a row it cannot write, so a row only the account's
  // currency rules out has to be left out by the browser, not just the rows no mapping could save
  it('leaves out a row the forecast predicts the server would refuse', async () => {
    const draft = await readExport()
    const parking = draft.rows.find((row) => row.journal_id === '16')!
    const tooPrecise = { ...parking, journal_id: '42', amount: '-5.001' }
    const rows = [...draft.rows, tooPrecise]

    const { options, payload } = stage(draft, rows)
    const forecast = forecastFireflyImport(rows, { fileId: draft.id, ...options })

    expect(isFireflyRowUploadable(tooPrecise)).toBe(true)
    expect(forecast.skippedRows.map((row) => [row.journalId, row.reason])).toEqual([
      [
        '42',
        'The amount has more decimal places than EUR has. A period is read as a decimal point, never as a separator between thousands.',
      ],
    ])
    expect(payload.rows.map((row) => row.journal_id)).toEqual(draft.rows.map((row) => row.journal_id))
  })

  it("starts each split's notes with the title of its transaction", async () => {
    const draft = await readExport()
    const { options, payload } = stage(draft, draft.rows)

    expect(payload.rows.map((row) => [row.journal_id, row.notes])).toEqual([
      ['16', null],
      ['14', null],
      ['9', 'Split transaction: Big Store run'],
      ['8', 'Split transaction: Big Store run'],
      ['7', null],
      ['5', null],
      ['1', null],
    ])

    const preview = buildFireflyPreviewRows({ ...options, rows: draft.rows, limit: 10, tagAnswers: NO_TAG_ANSWERS })
    expect(preview.find((row) => row.id === 'firefly-preview-9-0')?.transaction.notes).toBe(
      'Shop split: home\nSplit transaction: Big Store run',
    )
  })

  // Firefly III keeps the title on a group edited down to one split, and a hand-made file may leave
  // group ids blank, so only a group of more than one row is a split
  it('adds no title to a single journal or to rows without a group id', async () => {
    const draft = await readExport()
    const rows = draft.rows.map((row) => {
      if (row.journal_id === '5') return { ...row, group_title: 'Weekly shop' }
      if (row.journal_id === '16' || row.journal_id === '14') return { ...row, group_id: '', group_title: 'Errands' }
      return row
    })

    const sentNotes = stage(draft, rows)
      .payload.rows.filter((row) => ['5', '14', '16'].includes(row.journal_id))
      .map((row) => row.notes)
    expect(sentNotes).toEqual([null, null, null])
  })

  // A transaction holds a limited note, so a title that would take a split's notes past it is left
  // off rather than costing the split any of its own notes
  it('leaves the title off a split whose notes would no longer fit with it', async () => {
    const draft = await readExport()
    const titleLength = 'Split transaction: Big Store run\n'.length
    // The description is blanked, since it takes room from the notes too
    const withNotes = (notes: string) =>
      draft.rows.map((row) => (row.journal_id === '9' ? { ...row, notes, description: '' } : row))

    const fitting = 'n'.repeat(TRANSACTION_NOTES_MAX_LENGTH - titleLength)
    const tooLong = 'n'.repeat(TRANSACTION_NOTES_MAX_LENGTH - titleLength + 1)
    const sentNotes = (rows: CsvRow[]) => stage(draft, rows).payload.rows.find((row) => row.journal_id === '9')?.notes

    expect(sentNotes(withNotes(fitting))).toBe(`Split transaction: Big Store run\n${fitting}`)
    expect(sentNotes(withNotes(tooLong))).toBe(tooLong)
  })

  it('leaves the title off a split whose description leaves no room for it, keeping its own notes whole', async () => {
    const draft = await readExport()
    const rows = draft.rows.map((row) =>
      row.journal_id === '9' ? { ...row, description: 'd'.repeat(400), notes: 'n'.repeat(90) } : row,
    )
    const build = stage(draft, rows)

    expect(build.payload.rows.find((row) => row.journal_id === '9')?.notes).toBe('n'.repeat(90))
    expect(build.cutNoteCount).toBe(0)
  })

  it('cuts notes over the limit, keeps the row and counts the cut', async () => {
    const draft = await readExport()
    const rows = draft.rows.map((row) =>
      row.journal_id === '9' ? { ...row, notes: 'n'.repeat(TRANSACTION_NOTES_MAX_LENGTH + 1), description: '' } : row,
    )
    const build = stage(draft, rows)

    expect(build.payload.rows.find((row) => row.journal_id === '9')?.notes).toBe(
      'n'.repeat(TRANSACTION_NOTES_MAX_LENGTH),
    )
    expect(build.cutNoteCount).toBe(1)
  })

  // An upload batch holds at most 5,000 rows and 650 KB, so the transfers after the spending fill
  // batches of their own
  it('maps no category in a batch holding only transfers', async () => {
    const draft = await readExport()
    const spending = draft.rows.find((row) => row.journal_id === '5')!
    const transfer = draft.rows.find((row) => row.journal_id === '7')!
    const rows = [
      ...draft.rows,
      ...Array.from({ length: 5000 }, (_, index) => ({
        ...spending,
        group_id: String(index + 100),
        journal_id: String(index + 100),
      })),
      ...Array.from({ length: 3000 }, (_, index) => ({
        ...transfer,
        group_id: String(index + 6000),
        journal_id: String(index + 6000),
      })),
    ]
    const { options, payload } = stage(draft, rows)
    const [, checking, savings] = options.accountSources.list

    const batches = await buildJournalStageBatches(payload)
    const lastBatch = batches[batches.length - 1]
    expect(lastBatch.rows.every((row) => row.type === 'transfer')).toBe(true)
    expect(lastBatch.categories).toEqual([])
    expect(lastBatch.accounts.map((mapping) => mapping.source)).toEqual([checking.id, savings.id])
  })
})

describe('importing with the Firefly III accounts export', () => {
  const account = (name: string, type: string, active: string, role = '', currency = 'CAD'): CsvRow => ({
    type,
    name,
    active,
    currency_code: currency,
    role,
  })

  // An account whose only row the preview skips is still created from the accounts export, so
  // archiving it must never name an account the upload leaves out
  const WALLET_ROW: CsvRow = { ...ROW, journal_id: '2', source_name: 'Wallet' }
  const ACCOUNT_ROWS = [
    account('Chequing', 'Asset account', '', 'defaultAsset'),
    account('Wallet', 'Asset account', '1', 'cashWalletAsset'),
    account('Rainy Day', 'Asset account', '', 'savingAsset'),
    account('Old Loan', 'Loan', '1'),
    account('Market', 'Expense account', '1'),
  ]

  function build(accountMappings: (ids: Record<string, string>) => Record<string, string>, accounts = [ARCHIVED]) {
    const rows = [ROW, WALLET_ROW]
    const accountSources = getFireflyAccountSources(rows, readFireflyAccountDetails(ACCOUNT_ROWS))
    const ids = Object.fromEntries(accountSources.list.map((source) => [source.name, source.id]))
    const prefills = buildFireflyAccountPrefills(rows, accountSources, new Set(['CAD']))
    const result = buildFireflyImportPayload({
      transactionsFile: { ...TRANSACTIONS_FILE, rows },
      rows,
      skippedRows: new Set([ROW]),
      accountSources,
      accountMappings: accountMappings(ids),
      accountById: new Map(accounts.map((existing) => [existing.id, existing])),
      accountCreateDetails: Object.fromEntries(
        accountSources.list.map((source) => [source.id, { ...prefills[source.id], institutionId: '' }]),
      ),
      importedCategories: ['Groceries'],
      categoryMappings: { Groceries: 'groceries' },
      categoryCreateKinds: {},
      categoryRenames: {},
      categoryById: new Map(),
    })
    return { ids, result }
  }

  it('creates the accounts no uploaded row names, sends them with the first batch, and archives the inactive ones it creates', async () => {
    const { ids, result } = build((ids) => ({
      [ids.Chequing]: CREATE_ACCOUNT_VALUE,
      [ids.Wallet]: CREATE_ACCOUNT_VALUE,
      [ids['Rainy Day']]: CREATE_ACCOUNT_VALUE,

      // An account the user already has takes nothing here, so even an archived one is fine
      [ids['Old Loan']]: ARCHIVED.id,
    }))

    expect(result.errors).toEqual([])
    const sent = [ids.Chequing, ids.Wallet, ids['Rainy Day']]
    expect(result.payload?.accounts.map((mapping) => mapping.source).sort()).toEqual([...sent].sort())
    expect(result.payload?.accounts.find((mapping) => mapping.source === ids['Rainy Day'])).toMatchObject({
      create: { name: 'Rainy Day', account_type: 'savings', currency: 'CAD' },
    })
    expect([...result.writtenSources.accounts].sort()).toEqual([...sent].sort())
    expect(result.archiveAccountSources.sort()).toEqual([ids.Chequing, ids['Rainy Day']].sort())

    const [firstBatch] = await buildJournalStageBatches(result.payload!)
    expect(firstBatch.accounts.map((mapping) => mapping.source).sort()).toEqual([...sent].sort())
  })

  it('leaves an inactive account the user maps to one they already have unarchived', () => {
    const { ids, result } = build((ids) => ({
      [ids.Chequing]: CREATE_ACCOUNT_VALUE,
      [ids.Wallet]: CREATE_ACCOUNT_VALUE,
      [ids['Rainy Day']]: CHEQUING.id,
      [ids['Old Loan']]: CREATE_ACCOUNT_VALUE,
    }))

    expect(result.errors).toEqual([])
    expect(result.archiveAccountSources).toEqual([ids.Chequing])
  })

  // No group account is offered, so one still chosen is a stale answer, refused even where the
  // account would take no rows
  it('refuses a group account chosen for an account no uploaded row names', () => {
    const familyLoan = {
      id: 'family-loan',
      name: 'Family Loan',
      can_write: true,
      is_archived: false,
      group_id: 'family',
    } as AccountsOverview
    const { result } = build(
      (ids) => ({
        [ids.Chequing]: CREATE_ACCOUNT_VALUE,
        [ids.Wallet]: CREATE_ACCOUNT_VALUE,
        [ids['Rainy Day']]: CREATE_ACCOUNT_VALUE,
        [ids['Old Loan']]: familyLoan.id,
      }),
      [familyLoan],
    )

    expect(result.payload).toBeNull()
    expect(result.errors).toContain(
      "Link Old Loan to one of your own accounts or a new one. Migrations don't write to group accounts.",
    )
  })
})

// Firefly III lets a deposit go without a category, and the commit files a null category under
// (no category), so a deposit is sent with the money-in source by name to reach Other Income
describe('Firefly rows with no category', () => {
  const CURRENCIES: Currency[] = [{ id: 'CAD', name: 'Canadian Dollar', symbol: '$', minor_unit_exponent: 2 }]
  const DEPOSIT: CsvRow = {
    ...ROW,
    journal_id: '2',
    type: 'Deposit',
    amount: '2500.00',
    description: 'Pay',
    source_name: 'Employer',
    source_type: 'Revenue account',
    destination_name: 'Chequing',
    destination_type: 'Asset account',
    category: '',
  }
  const WITHDRAWAL: CsvRow = { ...ROW, category: '' }

  it('sends and previews money in under its own source, created as income', () => {
    const rows = [WITHDRAWAL, DEPOSIT]
    const { options, payload } = stageFireflyImportAsNew({ ...TRANSACTIONS_FILE, rows }, rows, CURRENCIES)

    expect(payload.rows.map((row) => [row.journal_id, row.category])).toEqual([
      ['1', '(no category)'],
      ['2', '(money in, no category)'],
    ])
    expect(payload.categories.map((category) => [category.source, category.create?.kind])).toEqual([
      ['(no category)', 'expense'],
      ['(money in, no category)', 'income'],
    ])

    const otherIncome = { id: 'other-income', name: 'Other Income', kind: 'income', is_system: true } as Category
    const preview = buildFireflyPreviewRows({
      ...options,
      tagAnswers: NO_TAG_ANSWERS,
      categoryById: new Map([[otherIncome.id, otherIncome]]),
      categoryMappings: { ...options.categoryMappings, '(money in, no category)': otherIncome.id },
      rows,
      limit: 10,
    })
    expect(preview.find((row) => row.id === 'firefly-preview-2-0')?.transaction.category_id).toBe(otherIncome.id)
  })
})

describe('the tag answers a Firefly III import sends', () => {
  const rows: CsvRow[] = [
    { ...ROW, tags: 'Trip, work' },
    { ...ROW, journal_id: '2', tags: 'TRIP' },
    { ...ROW, journal_id: '3', tags: '' },
  ]
  const accountSources = createNameKeyedAccountSources(['Chequing'])

  const build = (tagAnswers?: Parameters<typeof buildFireflyImportPayload>[0]['tagAnswers']) =>
    buildFireflyImportPayload({
      transactionsFile: TRANSACTIONS_FILE,
      skippedRows: new Set(),
      rows,
      accountSources,
      accountMappings: { Chequing: CHEQUING.id },
      accountById: new Map([[CHEQUING.id, CHEQUING]]),
      accountCreateDetails: {},
      importedCategories: ['Groceries'],
      categoryMappings: { Groceries: 'groceries' },
      categoryCreateKinds: {},
      categoryRenames: {},
      categoryById: new Map(),
      tagAnswers,
    })

  it('lists each tag the uploaded rows carry once, whatever the capitals', () => {
    expect(getFireflyImportedTags(rows, new Set(), accountSources)).toEqual(['Trip', 'work'])
  })

  it('leaves out a tag only a skipped row carries', () => {
    expect(getFireflyImportedTags(rows, new Set([rows[0]]), accountSources)).toEqual(['TRIP'])
  })

  it('carries the answers the user gave', () => {
    const result = build({
      importedTags: ['Trip', 'work'],
      matchedTagByKey: new Map(),
      tagMappings: { work: SKIP_TAG_VALUE },
      tagCreateNames: { Trip: 'Trips' },
    })

    expect(result.errors).toEqual([])
    expect(result.payload?.tags).toEqual([
      { source: 'Trip', create: { name: 'Trips' } },
      { source: 'work', skip: true },
    ])
  })

  it('sends no answers where none were asked for', () => {
    expect(build().payload?.tags).toEqual([])
  })

  it('refuses a tag created under a blank name', () => {
    const result = build({
      importedTags: ['Trip'],
      matchedTagByKey: new Map(),
      tagMappings: { Trip: CREATE_TAG_VALUE },
      tagCreateNames: { Trip: ' ' },
    })

    expect(result.payload).toBeNull()
    expect(result.errors).toContain(
      'The migration can\'t go ahead: the new tag "Trip" has no name. Enter one in Tag matching.',
    )
  })
})
