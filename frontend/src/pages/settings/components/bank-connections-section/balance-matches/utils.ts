import type { ConnectionBalanceMatch, RecordConnectionBalanceMatchesPayload } from '@/api/bank-sync'
import type { FieldProblems } from '@/utils/refusedSubmit'

/** What the user says a card's positive bank balance is, blank until they choose */
export type SignAnswer = 'owed' | 'credit' | ''

/** The user's answers, by account */
export type SignAnswers = Partial<Record<string, SignAnswer>>

export const NOTHING_LEFT_TO_MATCH = 'Every balance matches the bank.'
export const CHOOSE_SIGN_MESSAGE = 'Choose owed or credit'

const BLOCKED_NOTES: Record<NonNullable<ConnectionBalanceMatch['blocked_reason']>, string> = {
  read_only: "This account is read-only, so its balance can't be matched.",
  importing: 'Still importing. Its balance can be matched once that finishes.',
  no_bank_balance: "The bank hasn't sent a balance for this account yet.",
  unreadable_amount: "Please review this account's waiting transactions first. One has an amount that can't be read.",
}

/** One account of the list, with its amounts as the user's answer makes them */
export type BalanceMatchRow = {
  accountId: string
  bankBalance: number | null
  ledgerBalance: number | null

  /** The account's balance once the transactions waiting are approved, null when that can't be worked out */
  approvedBalance: number | null

  /** The adjustment to record, null while the row is blocked or its card's balance has no answer */
  amount: number | null
  adjustmentDate: string

  /** Why the row can't be matched yet, or null */
  blockedNote: string | null
  needsSign: boolean
  sign: SignAnswer
}

/**
 * Builds the list's rows. A card said to show what is owed as a positive balance has the bank's balance
 * turned around, as the server will once the answer is saved, so its adjustment is worked out again here
 */
export function buildBalanceMatchRows(matches: ConnectionBalanceMatch[], answers: SignAnswers): BalanceMatchRow[] {
  return matches.map((match) => {
    const { bank_balance: bank, ledger_balance: ledger, waiting_amount: waiting } = match
    const sign = match.owed_sign_unanswered ? (answers[match.account_id] ?? '') : ''
    const approvedBalance = ledger === null || waiting === null ? null : ledger + waiting
    const turned = sign === 'owed' && bank !== null
    const bankBalance = turned ? -bank : bank
    const amount = turned && approvedBalance !== null ? -bank - approvedBalance : match.amount
    return {
      accountId: match.account_id,
      bankBalance,
      ledgerBalance: ledger,
      approvedBalance,
      amount: match.owed_sign_unanswered && sign === '' ? null : amount,
      adjustmentDate: match.adjustment_date,
      blockedNote: match.blocked_reason && BLOCKED_NOTES[match.blocked_reason],
      needsSign: match.owed_sign_unanswered,
      sign,
    }
  })
}

/**
 * Why Match balances is unavailable on a connection, or null. A list still loading or not read leaves it
 * available, since the list itself then says what is the matter
 *
 * @param linkedCount - How many of the connection's bank accounts are linked
 */
export function describeMatchHold(
  linkedCount: number,
  matches: Pick<ConnectionBalanceMatch, 'blocked_reason'>[] | undefined,
): string | null {
  if (linkedCount === 0) return 'No bank account is linked yet.'
  if (!matches) return null
  if (matches.length === 0) return NOTHING_LEFT_TO_MATCH
  return matches.every((match) => match.blocked_reason === 'importing')
    ? 'Balances can be matched once importing finishes.'
    : null
}

/** The name of a card's answer among the problems a refused press marks, and the id of its control */
export function signField(accountId: string): string {
  return `balance-match-sign-${accountId}`
}

/** The rows a save covers: every one that isn't blocked */
export function listMatchable(rows: BalanceMatchRow[]): BalanceMatchRow[] {
  return rows.filter((row) => row.blockedNote === null)
}

/** The cards still to be answered. A press of the action button marks them */
export function findSignProblems(rows: BalanceMatchRow[]): FieldProblems<string> {
  return Object.fromEntries(
    listMatchable(rows)
      .filter((row) => row.needsSign)
      .map((row) => [signField(row.accountId), row.sign === '' ? CHOOSE_SIGN_MESSAGE : undefined]),
  )
}

/** The rows as the save sends them, each with the amount shown so one that has moved since is refused */
export function buildMatchesPayload(rows: BalanceMatchRow[]): RecordConnectionBalanceMatchesPayload['matches'] {
  return listMatchable(rows).flatMap(({ accountId, amount, needsSign, sign }) =>
    amount === null
      ? []
      : [
          {
            account_id: accountId,
            offered_amount: amount,
            ...(needsSign ? { bank_reports_owed_as_positive: sign === 'owed' } : {}),
          },
        ],
  )
}
