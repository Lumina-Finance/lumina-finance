import type { AccountsOverview, AccountType } from '@/api/accounts'
import {
  MAX_SET_UP_ACCOUNTS,
  type AccountSetup,
  type BankConnection,
  type BankProvider,
  type SetUpAccountRow,
  type SetUpBankAccount,
} from '@/api/bank-sync'
import type { DropdownOption } from '@/components/dropdown/Dropdown'
import { matchAccountName, normalizeAccountName } from '@/utils/accountNameMatch'
import { CREATE_ACCOUNT_TYPE_OPTIONS } from '@/utils/accountTypeOptions'
import { isValueAccount } from '@/utils/accountValue'
import { countNoun, groupByInstitution, isOwnPersonalAccount } from '@/utils/bankSync'
import { addDays, formatDateLabel, formatYmd, parseYmd } from '@/utils/date'
import { formatList } from '@/utils/formatList'
import type { FieldProblems } from '@/utils/refusedSubmit'
import { describeOverLimit } from '@/pages/settings/components/bank-connections-section/utils'

/** The answer that sets nothing up */
export const SKIP_VALUE = '__skip__'

// A new account's answer carries its type, so one dropdown settles both
const NEW_ACCOUNT_PREFIX = '__new__:'

/** The answer that makes a new account of a type */
export function newAccountValue(accountType: AccountType): string {
  return `${NEW_ACCOUNT_PREFIX}${accountType}`
}

/** The type of the new account an answer makes, or null for any other answer */
function readNewType(target: string): AccountType | null {
  return target.startsWith(NEW_ACCOUNT_PREFIX) ? (target.slice(NEW_ACCOUNT_PREFIX.length) as AccountType) : null
}

/** The start date's name among the problems a refused press marks. The rows' fields are named by rowField */
export const START_DATE_FIELD = 'account-setup-start-date'

const CHOOSE_ACCOUNT_MESSAGE = 'Please choose an account'

/**
 * Why a row starts skipped, shown in a warning icon. It is important when the bank account can't be
 * linked as things stand, and a warning when the user can still choose what happens to it
 */
export type SetupNote = { level: 'warn' | 'important'; text: string }

/**
 * What the table suggests for a row, and why when it starts skipped. The target is one of the user's accounts
 * by id, a newAccountValue, SKIP_VALUE, or blank while the user has to choose
 */
export type SetupSuggestion = { target: string; note: SetupNote | null }

/** What the user chose on each row, by bank account. A row left alone follows its suggestion */
export type SetupEdits = Partial<Record<string, string>>

/** What the suggestions are worked out from, beside the bank accounts themselves */
export type SetupContext = {
  userId: string
  accounts: AccountsOverview[]

  /** Every one of the user's connections, whose links say which accounts are taken */
  connections: BankConnection[]
  provider: Pick<BankProvider, 'institution_limit' | 'institutions_in_use'> | undefined

  /** The types of account bank sync takes. Any other is made for the user to keep up to date */
  linkableTypes: readonly AccountType[]
}

// The types a bank's own name for an account makes clear, the more telling first. A name that fits
// several, such as one saying both savings and investment, suggests none, since the type can't be
// changed later. A heloc's name also reads as a line of credit, and a mortgage's as a loan
const TYPE_WORDS: { type: AccountType; words: RegExp; covers?: AccountType }[] = [
  { type: 'heloc', words: /\b(heloc|home equity)\b/, covers: 'line_of_credit' },
  { type: 'mortgage', words: /\bmortgage\b/, covers: 'loan' },
  { type: 'line_of_credit', words: /\b(line of credit|credit line)\b/ },
  { type: 'loan', words: /\bloan\b/ },
  { type: 'credit_card', words: /\b(credit card|mastercard|visa|amex|american express)\b/ },
  { type: 'checking', words: /\b(checking|cheque|current account)\b/ },
  { type: 'savings', words: /\bsavings?\b/ },
  { type: 'term_deposit', words: /\b(gic|term deposit|certificate of deposit)\b/ },
  { type: 'investment', words: /\b(investments?|investing|brokerage|401 ?k|roth|ira)\b/ },
]

// A savings plan kept for one purpose often holds investments, so its name doesn't say which type it is
const PURPOSE_WORDS = /\b(retirement|registered|pension|health|education|college|tax free|rrsp|rrif|resp|tfsa|hsa)\b/

/** The names whose words fit a type but mean something else, by that type */
const NAMES_LEFT_OPEN: Partial<Record<AccountType, RegExp>> = { credit_card: /\bdebit\b/, savings: PURPOSE_WORDS }

/**
 * The account type a bank account's name makes clear, or blank when it names none or more than one. A
 * debit card's name carries a card network's, so a name saying debit never reads as a credit card, and a
 * retirement or health savings plan isn't read as a savings account
 */
export function suggestAccountType(name: string): AccountType | '' {
  const normalized = normalizeAccountName(name)
  const found = TYPE_WORDS.filter(
    ({ type, words }) => words.test(normalized) && !NAMES_LEFT_OPEN[type]?.test(normalized),
  )
  const covered = new Set(found.map((entry) => entry.covers))
  const clear = found.filter((entry) => !covered.has(entry.type))
  return clear.length === 1 ? clear[0].type : ''
}

/**
 * Whether two institutions' names clearly name different ones: neither holds the other once case and
 * punctuation are left out. A blank name says nothing either way
 */
function isDifferentInstitution(one: string, other: string): boolean {
  const [a, b] = [one, other].map((name) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''))
  return a !== '' && b !== '' && !a.includes(b) && !b.includes(a)
}

/**
 * Whether two names each carry an account number's digits and share none, as in "Chequing 1234" and
 * "Chequing 5678"
 */
function isDifferentNumber(one: string, other: string): boolean {
  const [a, b] = [one, other].map((name): string[] => name.match(/\b\d{3,}\b/g) ?? [])
  return a.length > 0 && b.length > 0 && !a.some((digits) => b.includes(digits))
}

/**
 * What each bank account starts at: linked to the one account whose name fits best, skipped when that
 * account can't take it, and a new account of the type its name makes clear when none fits. It is left to
 * the user when several fit equally, several bank accounts fit the same one, or no type is clear
 *
 * An account counts as fitting only in the same currency and, where it has an institution, at the same
 * one. Names carrying different account numbers never fit. An account already kept up to date by another bank account is left out. Bank accounts are read in
 * the order the table lists them, and once the institution limit is used up the rest start skipped
 */
export function suggestAnswers(
  bankAccounts: SetUpBankAccount[],
  { userId, accounts, connections, provider, linkableTypes }: SetupContext,
): Record<string, SetupSuggestion> {
  const waiting = new Set(
    connections.flatMap((connection) => connection.choose_again_links.map((link) => link.account_id)),
  )
  const linked = new Set(
    connections.flatMap((connection) => connection.accounts.map((bankAccount) => bankAccount.linked_account_id)),
  )
  const own = accounts.filter(
    (account) => isOwnPersonalAccount(account, userId) && (waiting.has(account.id) || !linked.has(account.id)),
  )

  const ordered = groupByInstitution(bankAccounts).flatMap((group) => group.accounts)
  const matches = new Map(
    ordered.map((bankAccount) => [
      bankAccount.external_id,
      bankAccount.custom_currency
        ? ({ kind: 'none' } as const)
        : matchAccountName(
            bankAccount.name,
            own.filter(
              (account) =>
                account.currency === bankAccount.currency &&
                !isDifferentNumber(account.name, bankAccount.name) &&
                !isDifferentInstitution(account.institution?.name ?? '', bankAccount.institution_name),
            ),
          ),
    ]),
  )
  const claims = new Map<string, number>()
  for (const match of matches.values()) {
    if (match.kind === 'one') claims.set(match.account.id, (claims.get(match.account.id) ?? 0) + 1)
  }

  const institutions = new Set(provider?.institutions_in_use)
  const limit = provider?.institution_limit ?? null
  const skip = (level: SetupNote['level'], text: string): SetupSuggestion => ({
    target: SKIP_VALUE,
    note: { level, text },
  })

  return Object.fromEntries(
    ordered.map((bankAccount): [string, SetupSuggestion] => {
      const { external_id: id, institution_name: institution } = bankAccount
      const match = matches.get(id) ?? { kind: 'none' }
      if (bankAccount.custom_currency) {
        return [id, skip('important', "This currency can't be used here")]
      }

      // The reasons no link is possible come before any likely match, since choosing the match couldn't link it
      if (bankAccount.create_refusal && (match.kind === 'none' || bankAccount.eligible_account_ids.length === 0)) {
        return [id, skip('important', bankAccount.create_refusal)]
      }
      const overLimit =
        !institutions.has(institution) && limit !== null && institutions.size >= limit ? describeOverLimit(limit) : null
      if (overLimit && match.kind !== 'none') return [id, skip('important', overLimit)]

      if (match.kind === 'tied') return [id, { target: '', note: null }]
      if (match.kind === 'one') {
        const { account } = match
        if (waiting.has(account.id)) {
          return [id, skip('warn', `Please choose a bank account again on ${account.name}'s page`)]
        }
        if ((claims.get(account.id) ?? 0) > 1) return [id, { target: '', note: null }]
        if (!bankAccount.eligible_account_ids.includes(account.id)) {
          return [id, skip('warn', `You already have ${account.name}`)]
        }
        institutions.add(institution)
        return [id, { target: account.id, note: null }]
      }

      // A type bank sync doesn't take is made without a link, so it never counts against the limit
      const accountType = suggestAccountType(bankAccount.name)
      if (accountType === '' || linkableTypes.includes(accountType)) {
        if (overLimit) return [id, skip('important', overLimit)]
        institutions.add(institution)
      }
      return [id, { target: accountType === '' ? '' : newAccountValue(accountType), note: null }]
    }),
  )
}

/**
 * A row's answer, what the user chose or else its suggestion. A choice the refreshed list no longer
 * offers, such as an account linked elsewhere meanwhile, goes back to the user
 */
function readAnswer(bankAccount: SetUpBankAccount, suggestion: SetupSuggestion, edit: string | undefined): string {
  const target = edit ?? suggestion.target
  const isOffered =
    ['', SKIP_VALUE, ...bankAccount.eligible_account_ids].includes(target) ||
    (readNewType(target) !== null && !bankAccount.create_refusal)
  return isOffered ? target : ''
}

/** One row of the table: its bank account, its answer and what the table says about it */
export type SetupRow = {
  bankAccount: SetUpBankAccount

  /** One of the user's accounts by id, a newAccountValue, SKIP_VALUE, or blank while the user has to choose */
  target: string
  note: SetupNote | null

  /** The type of the new account the row makes, or null when it makes none */
  newType: AccountType | null

  /** Whether the row makes an account the user keeps up to date, starting from the bank's balance */
  isManual: boolean
}

/**
 * Builds the table's rows, in the order the groups draw them
 *
 * @param linkableTypes - The types of account bank sync takes
 */
export function buildRows(
  bankAccounts: SetUpBankAccount[],
  suggestions: Record<string, SetupSuggestion>,
  edits: SetupEdits,
  linkableTypes: SetupContext['linkableTypes'],
): SetupRow[] {
  return groupByInstitution(bankAccounts)
    .flatMap((group) => group.accounts)
    .map((bankAccount) => {
      const suggestion = suggestions[bankAccount.external_id]
      const target = readAnswer(bankAccount, suggestion, edits[bankAccount.external_id])
      const newType = readNewType(target)
      return {
        bankAccount,
        target,
        // Why the row starts skipped. Once the user changes the account, the reason no longer applies
        note: target === suggestion.target ? suggestion.note : null,
        newType,
        isManual: newType !== null && !linkableTypes.includes(newType),
      }
    })
}

/** The rows that would be saved, leaving out the skipped and the unanswered */
export function listChosenRows(rows: SetupRow[]): SetupRow[] {
  return rows.filter((row) => row.target !== '' && row.target !== SKIP_VALUE)
}

/** The name of one row's dropdown among the problems a refused press marks, and the id of its control */
export function rowField(externalId: string): string {
  return `account-setup-account-${externalId}`
}

/** What a press of the action button would find wrong with each row */
export function findRowProblems(rows: SetupRow[]): FieldProblems<string> {
  return Object.fromEntries(
    rows.map(({ bankAccount, target }) => [
      rowField(bankAccount.external_id),
      target === '' ? CHOOSE_ACCOUNT_MESSAGE : undefined,
    ]),
  )
}

/** Every field a refused press can mark, in the order the table draws them */
export function listFields(rows: SetupRow[]): string[] {
  return [START_DATE_FIELD, ...rows.map((row) => rowField(row.bankAccount.external_id))]
}

/**
 * Why a new account of the type stays manual, short enough for one line of a tooltip, since the type
 * shows in the same row. A property or vehicle can never be linked, so its line promises nothing for later
 */
export function describeManualType(accountType: AccountType): string {
  return `Bank sync can't link this type${isValueAccount({ account_type: accountType }) ? '' : ' yet'}`
}

/**
 * Why nothing can be saved however the rows are filled in, or null: every row is skipped, more are
 * chosen than one save takes, or the links would reach more institutions than the user may link
 */
export function findSetupHold(
  rows: SetupRow[],
  provider: Pick<BankProvider, 'institution_limit' | 'institutions_in_use'> | undefined,
): string | null {
  const chosen = listChosenRows(rows)
  if (rows.length > 0 && rows.every((row) => row.target === SKIP_VALUE)) {
    return 'Please choose at least one account to set up.'
  }
  if (chosen.length > MAX_SET_UP_ACCOUNTS) {
    return `Up to ${MAX_SET_UP_ACCOUNTS} accounts can be set up at once. Please skip some for now.`
  }

  const limit = provider?.institution_limit ?? null
  const institutions = new Set([
    ...(provider?.institutions_in_use ?? []),
    ...chosen.filter((row) => !row.isManual).map((row) => row.bankAccount.institution_name),
  ])
  if (limit !== null && institutions.size > Math.max(limit, provider?.institutions_in_use.length ?? 0)) {
    return `Linking these would go over your limit of ${countNoun(limit, 'institution')}. Please skip some.`
  }
  return null
}

// An acronym, such as HELOC, keeps its capitals inside a label
const NEW_ACCOUNT_OPTIONS: DropdownOption[] = CREATE_ACCOUNT_TYPE_OPTIONS.map(({ value, label }) => ({
  value: newAccountValue(value as AccountType),
  label: `New ${label === label.toUpperCase() ? label : label.toLowerCase()}`,
  group: 'New account',
}))

/**
 * What a row's dropdown offers: skipping it, the user's accounts with their types, and a new account of each
 * type. An account another row already takes stays listed but can't be chosen, since each account follows one
 * bank account
 *
 * @param takenIds - The accounts the other rows go to
 */
export function buildTargetOptions(
  bankAccount: SetUpBankAccount,
  accountById: ReadonlyMap<string, AccountsOverview>,
  takenIds: ReadonlySet<string>,
): DropdownOption[] {
  const skip = { value: SKIP_VALUE, label: 'Skip' }
  if (bankAccount.custom_currency) return [skip]
  const eligible = bankAccount.eligible_account_ids
    .map((id) => accountById.get(id))
    .filter((account) => account !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name))
  return [
    skip,
    ...eligible.map((account) => ({
      value: account.id,
      label: account.name,
      group: 'Your accounts',
      detail: CREATE_ACCOUNT_TYPE_OPTIONS.find((option) => option.value === account.account_type)?.label,
      disabled: takenIds.has(account.id),
      ...(takenIds.has(account.id) ? { badge: 'Chosen' } : {}),
    })),
    ...(bankAccount.create_refusal ? [] : NEW_ACCOUNT_OPTIONS),
  ]
}

// The most characters an account's name holds, matching the backend
const ACCOUNT_NAME_MAX_LENGTH = 256

/** The rows as the save sends them. A new account's name is the bank account's own, or its institution's when the bank gave none */
export function buildSetupPayload(rows: SetupRow[]): SetUpAccountRow[] {
  return listChosenRows(rows).map(({ bankAccount, target, newType }) => {
    const external = { external_account_id: bankAccount.external_id }
    if (newType === null) return { ...external, account_id: target }
    return {
      ...external,
      create: {
        name: (bankAccount.name.trim() || bankAccount.institution_name.trim()).slice(0, ACCOUNT_NAME_MAX_LENGTH),
        account_type: newType,
      },
    }
  })
}

// Accounts past this many are counted rather than named, so the note stays two sentences
const NAMED_ACCOUNTS = 3

/** Names the user's accounts among the chosen rows that fit a test, with the count that decides the verb, or null for none */
function nameAccounts(
  rows: SetupRow[],
  accountById: ReadonlyMap<string, AccountsOverview>,
  fits: (accountId: string) => boolean,
): { names: string; isOne: boolean } | null {
  const names = listChosenRows(rows)
    .filter((row) => fits(row.target))
    .map((row) => accountById.get(row.target)?.name ?? '')
    .filter((name) => name !== '')
  if (names.length === 0) return null

  const named =
    names.length > NAMED_ACCOUNTS
      ? [...names.slice(0, NAMED_ACCOUNTS - 1), `${names.length - NAMED_ACCOUNTS + 1} other accounts`]
      : names
  return { names: formatList(named), isOne: names.length === 1 }
}

/** The days the server lets an import start on, and what each account already holds */
type StartFacts = Pick<AccountSetup, 'earliest_start_date' | 'latest_start_date' | 'latest_transaction_dates'>

/** The day after a day, both as "YYYY-MM-DD" */
function dayAfter(day: string): string {
  const parsed = parseYmd(day)
  return parsed ? formatYmd(addDays(parsed, 1)) : day
}

/** A date as a notice shows it, its parts held together so a narrow screen never splits it across lines */
function formatNoticeDate(day: string): string {
  return formatDateLabel(day).replaceAll(' ', '\u00a0')
}

/** Whether an import may start on a day, false for a blank one */
function isStartAllowed(day: string, { earliest_start_date: earliest, latest_start_date: today }: StartFacts): boolean {
  return day >= earliest && day <= today
}

/**
 * Whether an account's own transactions move its import past the day chosen, to the day after its latest
 * one or to today when that one is from today
 */
function isMovedLater(latest: string | undefined, chosenStart: string, today: string): boolean {
  return latest !== undefined && latest >= chosenStart && chosenStart < today
}

/**
 * Says that each chosen account with transactions on or after the date chosen carries on from its latest
 * one, and that every other linked account follows the date. Null when none has any, or while the date is
 * blank or one no import may start on
 *
 * @param chosenStart - The day chosen, as "YYYY-MM-DD"
 */
export function describeStartAfterLatest(
  rows: SetupRow[],
  facts: StartFacts,
  chosenStart: string,
  accountById: ReadonlyMap<string, AccountsOverview>,
): string | null {
  if (!isStartAllowed(chosenStart, facts)) return null
  const { latest_start_date: today, latest_transaction_dates: latestDates } = facts
  const isMoved = (id: string) => isMovedLater(latestDates[id], chosenStart, today)
  const found = nameAccounts(rows, accountById, isMoved)
  if (!found) return null

  const targets = listChosenRows(rows)
    .filter((row) => !row.isManual)
    .map((row) => row.target)
  const latest = latestDates[targets.find(isMoved) ?? '']
  const starts = !found.isOne
    ? `${found.names} already have transactions, so importing will carry on from each account's latest transaction.`
    : latest === today
      ? `${found.names} already has transactions up to today, so importing will start from today.`
      : `${found.names} already has transactions up to ${formatNoticeDate(latest)}, so it will import only later transactions.`
  return targets.every(isMoved) ? starts : `${starts} Every other linked account will import from the date above.`
}

/** Asks the user to check for repeats in a chosen account holding a transaction today, a day its import still covers, or null when none does */
export function describeOverlap(
  rows: SetupRow[],
  { latest_start_date: today, latest_transaction_dates: latestDates }: StartFacts,
  accountById: ReadonlyMap<string, AccountsOverview>,
): string | null {
  const found = nameAccounts(rows, accountById, (id) => latestDates[id] === today)
  if (!found) return null
  return `The bank may send transactions from today that ${found.names} already ${found.isOne ? 'has' : 'have'}. Please check for repeats when you review them.`
}

/**
 * Warns that no import will bring in the days between a chosen account's latest transaction and the date
 * chosen. Null when there are none, or while the date is blank or one no import may start on
 *
 * @param chosenStart - The day chosen, as "YYYY-MM-DD"
 */
export function describeGap(
  rows: SetupRow[],
  facts: StartFacts,
  chosenStart: string,
  accountById: ReadonlyMap<string, AccountsOverview>,
): string | null {
  if (!isStartAllowed(chosenStart, facts)) return null
  const { earliest_start_date: earliest, latest_transaction_dates: latestDates } = facts
  const found = nameAccounts(rows, accountById, (id) => id in latestDates && dayAfter(latestDates[id]) < chosenStart)
  if (!found) return null
  const latest = found.isOne ? 'its latest transaction' : 'their latest transactions'
  const day = formatNoticeDate(chosenStart)
  return chosenStart > earliest
    ? `Importing into ${found.names} will start on ${day} and leave out the days since ${latest}. Please choose an earlier date to include more of those days.`
    : `Importing into ${found.names} will start on ${day}, the earliest day possible, and leave out the days since ${latest}. Please add any transactions from those days by hand.`
}

/**
 * Asks the user to delete the transactions a chosen account holds after today once the bank's own arrive,
 * since each would otherwise count twice, or null when none holds any
 */
export function describeLaterTransactions(
  rows: SetupRow[],
  laterAccountIds: AccountSetup['accounts_with_later_transactions'],
  accountById: ReadonlyMap<string, AccountsOverview>,
): string | null {
  const found = nameAccounts(rows, accountById, (id) => laterAccountIds.includes(id))
  if (!found) return null
  return `${found.names} ${found.isOne ? 'has' : 'have'} transactions dated after today, and bank sync adds the bank's transactions on those days too. Please delete each one when the bank's version arrives.`
}

/** What the toast says once saved. Only a linked account imports, so a save of manual ones alone leaves it out */
export function describeSetUp(rows: SetupRow[]): string {
  const chosen = listChosenRows(rows)
  const done = `${countNoun(chosen.length, 'account')} set up.`
  return chosen.some((row) => !row.isManual) ? `${done} Importing starts shortly.` : done
}
