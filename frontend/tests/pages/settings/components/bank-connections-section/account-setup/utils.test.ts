/**
 * Covers the rules behind the table that sets up a connection's accounts: what each bank account starts
 * at, what a save would find wrong, and what it sends
 *
 * These tests catch a bank account linked by default to an account in another currency, at another bank,
 * already linked, tied with another or wanted by two bank accounts, a new account suggested from a name
 * that leaves its type open, a choice missing from a row's dropdown, rows past the institution limit
 * starting as links, an edited row falling back to its suggestion, a choice that is no longer offered being
 * sent, and a manual account sent as a link
 */
import { describe, expect, it } from 'vitest'
import type { AccountsOverview, AccountType } from '@/api/accounts'
import { MAX_SET_UP_ACCOUNTS, type BankConnection, type SetUpBankAccount } from '@/api/bank-sync'
import {
  buildRows,
  buildSetupPayload,
  buildTargetOptions,
  describeGap,
  describeLaterTransactions,
  describeManualType,
  describeOverlap,
  describeSetUp,
  describeStartAfterLatest,
  findRowProblems,
  findSetupHold,
  newAccountValue,
  rowField,
  SKIP_VALUE,
  suggestAccountType,
  suggestAnswers,
  type SetupContext,
  type SetupEdits,
} from '@/pages/settings/components/bank-connections-section/account-setup/utils'
import { CREATE_ACCOUNT_TYPE_OPTIONS } from '@/utils/accountTypeOptions'

const LINKABLE: AccountType[] = ['checking', 'savings', 'credit_card']

function bankAccount(overrides: Partial<SetUpBankAccount> = {}): SetUpBankAccount {
  return {
    external_id: 'ACT-1',
    name: 'Everyday Chequing',
    institution_name: 'Harbour Bank',
    currency: 'CAD',
    custom_currency: false,
    balance: 120_050,
    create_refusal: null,
    eligible_account_ids: ['account-1', 'account-2'],
    ...overrides,
  } as SetUpBankAccount
}

function account(overrides: Record<string, unknown> = {}): AccountsOverview {
  return {
    id: 'account-1',
    name: 'Everyday Checking',
    currency: 'CAD',
    account_type: 'checking',
    owner_id: 'user-1',
    group_id: null,
    institution: null,
    ...overrides,
  } as unknown as AccountsOverview
}

function connection(overrides: Partial<BankConnection> = {}): BankConnection {
  return { accounts: [], choose_again_links: [], ...overrides } as unknown as BankConnection
}

function context(overrides: Partial<SetupContext> = {}): SetupContext {
  return {
    userId: 'user-1',
    accounts: [account()],
    connections: [],
    provider: { institution_limit: null, institutions_in_use: [] },
    linkableTypes: LINKABLE,
    ...overrides,
  }
}

function rowsFor(bankAccounts: SetUpBankAccount[], edits: SetupEdits = {}, overrides: Partial<SetupContext> = {}) {
  return buildRows(bankAccounts, suggestAnswers(bankAccounts, context(overrides)), edits, LINKABLE)
}

const targetFor = (bank: SetUpBankAccount, overrides: Partial<SetupContext> = {}) =>
  suggestAnswers([bank], context(overrides))[bank.external_id].target

describe('suggestAccountType', () => {
  it.each([
    ['Everyday Chequing', 'checking'],
    ['High Interest Savings', 'savings'],
    ['Travel Visa', 'credit_card'],
    ['Home Equity Line of Credit', 'heloc'],
    ['Mortgage Loan', 'mortgage'],
    ['Visa Debit', ''],
    ['Savings Investment', ''],
    ['Retirement Savings Plan', ''],
    ['Health Savings Account', ''],
    ['Account 4021', ''],
  ])('reads %s as "%s"', (name, type) => {
    expect(suggestAccountType(name)).toBe(type)
  })
})

describe('suggestAnswers', () => {
  it('links the one account whose name fits, and makes a new one when none does', () => {
    expect(targetFor(bankAccount())).toBe('account-1')
    expect(targetFor(bankAccount({ name: 'Holiday savings' }))).toBe(newAccountValue('savings'))
  })

  it('leaves a new account unchosen while its name makes no type clear', () => {
    expect(suggestAnswers([bankAccount({ name: 'Account 4021' })], context())['ACT-1']).toEqual({
      target: '',
      note: null,
    })
  })

  it('passes over an account in another currency, at another institution or already linked', () => {
    expect(targetFor(bankAccount({ currency: 'USD' }))).toBe(newAccountValue('checking'))
    expect(targetFor(bankAccount(), { accounts: [account({ institution: { name: 'Northshore Bank' } })] })).toBe(
      newAccountValue('checking'),
    )
    const linked = connection({ accounts: [{ linked_account_id: 'account-1' }] as BankConnection['accounts'] })
    expect(targetFor(bankAccount(), { connections: [linked] })).toBe(newAccountValue('checking'))
  })

  it('takes an institution named a little differently as the same one', () => {
    expect(targetFor(bankAccount(), { accounts: [account({ institution: { name: 'Harbour Bank Canada' } })] })).toBe(
      'account-1',
    )
  })

  it('leaves two accounts of the same name, or two bank accounts fitting one, unchosen with no warning', () => {
    const unchosen = { target: '', note: null }
    const tied = context({ accounts: [account(), account({ id: 'account-2' })] })
    expect(suggestAnswers([bankAccount()], tied)['ACT-1']).toMatchObject(unchosen)

    const both = suggestAnswers([bankAccount(), bankAccount({ external_id: 'ACT-2' })], context())
    expect([both['ACT-1'], both['ACT-2']]).toMatchObject([unchosen, unchosen])
  })

  it('starts bank accounts past the institution limit skipped, counting the ones before them', () => {
    const answers = suggestAnswers(
      [
        bankAccount({ name: 'Travel Visa' }),
        bankAccount({ external_id: 'ACT-2', name: 'Holiday savings', institution_name: 'Northshore Bank' }),
        bankAccount({ external_id: 'ACT-3', name: 'Car loan', institution_name: 'Northshore Bank' }),
      ],
      context({ provider: { institution_limit: 1, institutions_in_use: [] } }),
    )

    expect(answers['ACT-1'].target).toBe(newAccountValue('credit_card'))
    expect(answers['ACT-2']).toMatchObject({ target: SKIP_VALUE, note: { level: 'important' } })
    // A loan is made without a link, so the limit doesn't hold it
    expect(answers['ACT-3'].target).toBe(newAccountValue('loan'))
  })

  it('passes over an account whose name carries another account number', () => {
    const numbered = { accounts: [account({ name: 'Joint Everyday Checking 5678' })] }
    expect(targetFor(bankAccount({ name: 'Joint Everyday Chequing 1234' }), numbered)).toBe(newAccountValue('checking'))
    expect(targetFor(bankAccount({ name: 'Joint Everyday Chequing 5678' }), numbered)).toBe('account-1')
  })

  it('passes over an account shared through a group or belonging to someone else', () => {
    expect(targetFor(bankAccount(), { accounts: [account({ owner_id: null, group_id: 'group-1' })] })).toBe(
      newAccountValue('checking'),
    )
  })

  it("skips, with the reason, an account waiting for its bank account to be chosen again or that can't take a link", () => {
    const waiting = connection({
      choose_again_links: [{ account_id: 'account-1' }] as BankConnection['choose_again_links'],
    })
    const again = suggestAnswers([bankAccount()], context({ connections: [waiting] }))['ACT-1']
    expect(again).toMatchObject({
      target: SKIP_VALUE,
      note: { level: 'warn', text: "Please choose a bank account again on Everyday Checking's page" },
    })

    const ineligible = suggestAnswers([bankAccount({ eligible_account_ids: [] })], context())['ACT-1']
    expect(ineligible).toMatchObject({
      target: SKIP_VALUE,
      note: { level: 'warn', text: 'You already have Everyday Checking' },
    })
  })

  it('counts an institution once, with the ones in use, before skipping a matched account past the limit', () => {
    const provider = { institution_limit: 1, institutions_in_use: ['Harbour Bank'] }
    const cards = [bankAccount({ name: 'Visa' }), bankAccount({ external_id: 'ACT-2', name: 'Holiday savings' })]
    const answers = suggestAnswers(cards, context({ provider }))
    expect([answers['ACT-1'].target, answers['ACT-2'].target]).toEqual([
      newAccountValue('credit_card'),
      newAccountValue('savings'),
    ])

    expect(targetFor(bankAccount({ institution_name: 'Northshore Bank' }), { provider })).toBe(SKIP_VALUE)
  })

  it('skips a bank account no new account can be made for, and offers none, while a match still links', () => {
    const refused = bankAccount({ name: 'Holiday savings', create_refusal: 'No account can be in XTS.' })
    expect(suggestAnswers([refused], context())['ACT-1']).toMatchObject({
      target: SKIP_VALUE,
      note: { level: 'important', text: 'No account can be in XTS.' },
    })
    expect(buildTargetOptions(refused, new Map(), new Set()).map(({ value }) => value)).toEqual([SKIP_VALUE])
    expect(rowsFor([refused], { 'ACT-1': newAccountValue('savings') })[0].target).toBe('')
    expect(targetFor(bankAccount({ create_refusal: 'No account can be in XTS.' }))).toBe('account-1')
  })

  it("gives the reason a bank account can't be linked ahead of any likely match", () => {
    const tied = [account(), account({ id: 'account-2' })]
    const refused = bankAccount({ create_refusal: 'No account can be in XTS.', eligible_account_ids: [] })
    const overLimit = { institution_limit: 1, institutions_in_use: ['Northshore Bank'] }
    for (const accounts of [[account()], tied]) {
      expect(suggestAnswers([refused], context({ accounts }))['ACT-1']).toMatchObject({
        target: SKIP_VALUE,
        note: { level: 'important', text: 'No account can be in XTS.' },
      })
      expect(suggestAnswers([bankAccount()], context({ accounts, provider: overLimit }))['ACT-1']).toMatchObject({
        target: SKIP_VALUE,
        note: { level: 'important', text: 'Linking here would go over your limit of 1 institution.' },
      })
    }
  })

  it('skips a bank account in a currency of its own', () => {
    expect(suggestAnswers([bankAccount({ custom_currency: true })], context())['ACT-1']).toMatchObject({
      target: SKIP_VALUE,
      note: { level: 'important' },
    })
  })
})

describe('the rows', () => {
  it('keep what the user changed over the suggestion, and drop the note that explained it', () => {
    const taken = bankAccount({ eligible_account_ids: ['account-2'] })
    expect(rowsFor([taken])[0].note).toMatchObject({ level: 'warn', text: 'You already have Everyday Checking' })

    const [row] = rowsFor([taken], { 'ACT-1': 'account-2' })
    expect(row.target).toBe('account-2')
    expect(row.note).toBeNull()
  })

  it('hand a choice the list no longer offers back to the user', () => {
    const [row] = rowsFor([bankAccount({ eligible_account_ids: [] })], { 'ACT-1': 'account-1' })
    expect(row.target).toBe('')
  })

  it('ask for an account only where none is chosen', () => {
    const unnamed = bankAccount({ name: 'Account 4021' })
    const problem = (edits?: SetupEdits) => findRowProblems(rowsFor([unnamed], edits))[rowField('ACT-1')]
    expect(problem()).toBe('Please choose an account')
    expect(problem({ 'ACT-1': SKIP_VALUE })).toBeUndefined()
    expect(problem({ 'ACT-1': newAccountValue('savings') })).toBeUndefined()
  })

  it('offer skipping, the accounts with their types, then a new account of each type', () => {
    const options = buildTargetOptions(bankAccount(), new Map([['account-1', account()]]), new Set())
    expect(options.slice(0, 2)).toMatchObject([
      { value: SKIP_VALUE, label: 'Skip' },
      { value: 'account-1', label: 'Everyday Checking', group: 'Your accounts', detail: 'Checking', disabled: false },
    ])
    expect(options.slice(2).every(({ group }) => group === 'New account')).toBe(true)
    expect(options).toHaveLength(2 + CREATE_ACCOUNT_TYPE_OPTIONS.length)
    expect(options.map(({ label }) => label)).toEqual(expect.arrayContaining(['New credit card', 'New HELOC']))
  })

  it('offer an account another row takes as already chosen', () => {
    const accounts = new Map([['account-1', account()]])
    const option = buildTargetOptions(bankAccount(), accounts, new Set(['account-1'])).find(
      ({ value }) => value === 'account-1',
    )
    expect(option).toMatchObject({ disabled: true, badge: 'Chosen' })
  })
})

describe('findSetupHold', () => {
  it('holds a save with every row skipped, or with more rows than one save takes', () => {
    expect(findSetupHold(rowsFor([bankAccount()], { 'ACT-1': SKIP_VALUE }), undefined)).toContain('at least one')

    const many = Array.from({ length: MAX_SET_UP_ACCOUNTS + 1 }, (_, index) =>
      bankAccount({ external_id: `ACT-${index}`, name: 'Holiday savings' }),
    )
    expect(findSetupHold(rowsFor(many), undefined)).toContain(`Up to ${MAX_SET_UP_ACCOUNTS} accounts`)
    expect(findSetupHold(rowsFor(many.slice(1)), undefined)).toBeNull()
  })

  it('holds links that go over the institution limit, but never manual accounts', () => {
    const provider = { institution_limit: 1, institutions_in_use: ['Northshore Bank'] }
    const create = (accountType: AccountType): SetupEdits => ({ 'ACT-1': newAccountValue(accountType) })

    expect(findSetupHold(rowsFor([bankAccount()], create('checking')), provider)).toContain('limit of 1 institution')
    expect(findSetupHold(rowsFor([bankAccount()], create('investment')), provider)).toBeNull()
  })
})

describe('findSetupHold for a user already over the limit', () => {
  it('still takes another account at an institution in use', () => {
    const provider = { institution_limit: 1, institutions_in_use: ['Harbour Bank', 'Northshore Bank'] }
    expect(findSetupHold(rowsFor([bankAccount()]), provider)).toBeNull()
  })
})

describe('buildSetupPayload', () => {
  it('sends links, new linked accounts and manual ones, and leaves out the skipped', () => {
    const rows = rowsFor([
      bankAccount(),
      bankAccount({ external_id: 'ACT-2', name: 'Travel Visa' }),
      bankAccount({ external_id: 'ACT-3', name: 'Car loan' }),
      bankAccount({ external_id: 'ACT-4', name: 'Points', custom_currency: true }),
    ])

    expect(buildSetupPayload(rows)).toHaveLength(3)
    expect(buildSetupPayload(rows)).toEqual(
      expect.arrayContaining([
        { external_account_id: 'ACT-1', account_id: 'account-1' },
        { external_account_id: 'ACT-2', create: { name: 'Travel Visa', account_type: 'credit_card' } },
        { external_account_id: 'ACT-3', create: { name: 'Car loan', account_type: 'loan' } },
      ]),
    )
  })

  it('fits a long name to the most an account takes, and names a nameless one after its institution', () => {
    const [long] = buildSetupPayload(rowsFor([bankAccount({ name: `Savings ${'x'.repeat(300)}` })]))
    expect(long).toMatchObject({ create: { name: expect.stringMatching(/^Savings x{248}$/) } })

    const [blank] = buildSetupPayload(rowsFor([bankAccount({ name: ' ' })], { 'ACT-1': newAccountValue('savings') }))
    expect(blank).toMatchObject({ create: { name: 'Harbour Bank' } })
  })
})

describe('the notices about where imports start', () => {
  const accounts = new Map([
    ['account-1', account()],
    ['account-2', account({ id: 'account-2', name: 'Travel' })],
  ])
  const facts = (latest: Record<string, string>) => ({
    earliest_start_date: '2026-01-01',
    latest_start_date: '2026-06-12',
    latest_transaction_dates: latest,
  })
  const everyday = bankAccount()
  const travel = bankAccount({ external_id: 'ACT-2', name: 'Travel' })
  const linked: SetupEdits = { 'ACT-1': 'account-1', 'ACT-2': 'account-2' }
  const oneNew: SetupEdits = { ...linked, 'ACT-2': newAccountValue('savings') }
  const oneManual: SetupEdits = { ...linked, 'ACT-2': newAccountValue('investment') }
  const theRest = ' Every other linked account will import from the date above.'
  const start = '2026-06-01'

  it.each([
    ['2026-06-01', 'up to Jun\u00a01,\u00a02026, so it will import only later transactions.'],
    ['2026-06-10', 'up to Jun\u00a010,\u00a02026, so it will import only later transactions.'],
    ['2026-06-12', 'up to today, so importing will start from today.'],
  ])('say an account holding transactions up to %s carries on from there', (day, ending) => {
    const only = `Everyday Checking already has transactions ${ending}`
    const latest = facts({ 'account-1': day })
    expect(describeStartAfterLatest(rowsFor([everyday]), latest, start, accounts)).toBe(only)
    expect(describeStartAfterLatest(rowsFor([everyday, travel], linked), latest, start, accounts)).toBe(only + theRest)
    expect(describeStartAfterLatest(rowsFor([everyday, travel], oneNew), latest, start, accounts)).toBe(only + theRest)
    expect(describeStartAfterLatest(rowsFor([everyday, travel], oneManual), latest, start, accounts)).toBe(only)
  })

  it.each(['', '2025-12-31', '2026-06-13'])('say nothing of a start of "%s", which no import takes', (refused) => {
    const held = facts({ 'account-1': '2025-06-10', 'account-2': '2026-06-12' })
    const rows = rowsFor([everyday, travel], linked)
    const notices = [describeStartAfterLatest, describeGap].map((describeNotice) =>
      describeNotice(rows, held, refused, accounts),
    )
    expect(notices).toEqual([null, null])
  })

  it('leave an account whose transactions all come before the date chosen to that date', () => {
    const latest = facts({ 'account-1': '2026-06-10', 'account-2': '2026-05-31' })
    expect(describeStartAfterLatest(rowsFor([everyday, travel], linked), latest, start, accounts)).toBe(
      `Everyday Checking already has transactions up to Jun\u00a010,\u00a02026, so it will import only later transactions.${theRest}`,
    )
    expect(describeStartAfterLatest(rowsFor([everyday, travel], linked), latest, '2026-06-11', accounts)).toBeNull()
    expect(describeStartAfterLatest(rowsFor([everyday]), facts({}), start, accounts)).toBeNull()
  })

  it('name every account moved past the date, one holding a transaction today included', () => {
    const both = facts({ 'account-1': '2026-06-10', 'account-2': '2026-06-12' })
    const rows = rowsFor([everyday, travel], linked)
    expect(describeStartAfterLatest(rows, both, start, accounts)).toBe(
      "Everyday Checking and Travel already have transactions, so importing will carry on from each account's latest transaction.",
    )
    expect(describeOverlap(rows, both, accounts)).toBe(
      'The bank may send transactions from today that Travel already has. Please check for repeats when you review them.',
    )
    expect(describeStartAfterLatest(rows, both, '2026-06-12', accounts)).toBeNull()
  })

  it('say which days the date chosen leaves out, and offer an earlier date only where there is one', () => {
    const latest = facts({ 'account-1': '2025-06-10' })
    expect(describeGap(rowsFor([everyday]), latest, start, accounts)).toBe(
      'Importing into Everyday Checking will start on Jun\u00a01,\u00a02026 and leave out the days since its latest transaction. Please choose an earlier date to include more of those days.',
    )
    expect(describeGap(rowsFor([everyday]), latest, '2026-01-01', accounts)).toBe(
      'Importing into Everyday Checking will start on Jan\u00a01,\u00a02026, the earliest day possible, and leave out the days since its latest transaction. Please add any transactions from those days by hand.',
    )
  })

  it.each([
    ['2026-05-30', [false, true]],
    ['2026-05-31', [false, false]],
    ['2026-06-11', [false, false]],
    ['2026-06-12', [true, false]],
  ])('warn of repeats or missing days only where a latest transaction on %s brings them', (latest, shown) => {
    const held = facts({ 'account-1': latest })
    const rows = rowsFor([everyday])
    const notices = [describeOverlap(rows, held, accounts), describeGap(rows, held, start, accounts)]
    expect(notices.map((notice) => notice !== null)).toEqual(shown)
  })
})

describe('describeLaterTransactions', () => {
  it('names a chosen account holding transactions after today', () => {
    const accounts = new Map([['account-1', account()]])
    expect(describeLaterTransactions(rowsFor([bankAccount()]), ['account-1'], accounts)).toContain(
      'Everyday Checking has transactions dated after today',
    )
    expect(describeLaterTransactions(rowsFor([bankAccount()]), [], accounts)).toBeNull()
  })
})

describe('describeManualType', () => {
  it('says a type may be linked later, but never a property or vehicle', () => {
    expect(describeManualType('mortgage')).toBe("Bank sync can't link this type yet")
    expect(describeManualType('vehicle')).toBe("Bank sync can't link this type")
  })
})

describe('describeSetUp', () => {
  it('mentions importing only when an account is linked', () => {
    expect(describeSetUp(rowsFor([bankAccount()]))).toBe('1 account set up. Importing starts shortly.')
    expect(describeSetUp(rowsFor([bankAccount({ name: 'Car loan' })]))).toBe('1 account set up.')
  })
})
