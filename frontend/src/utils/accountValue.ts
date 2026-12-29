import type { AccountType } from '@/api/accounts/types'

const VALUE_ACCOUNT_TYPES: ReadonlySet<AccountType> = new Set<AccountType>(['property', 'vehicle'])

/** Why a list that writes transactions shows a property or vehicle account without letting it be chosen */
export const VALUE_ACCOUNT_REASON = 'Only takes updates to its value'

/** What an account's figure is called: money held is a balance, and something owned has a value */
export type AccountFigure = 'balance' | 'value'

/** Each figure as it opens a label */
export const ACCOUNT_FIGURE_LABELS: Record<AccountFigure, string> = { balance: 'Balance', value: 'Value' }

type TypedAccount = { account_type: AccountType } | null | undefined

/**
 * Whether an account stands for something owned rather than money held, as a house or a car does
 *
 * Such an account has a value rather than a balance. It changes only as that value is updated, so it takes no
 * spending, income, transfer or import, and doesn't count as money to live on
 *
 * @param account - The account. Nothing, where none has been loaded, is taken as holding money
 */
export function isValueAccount(account: TypedAccount): boolean {
  return account != null && VALUE_ACCOUNT_TYPES.has(account.account_type)
}

/** What to call the figure an account shows */
export function getAccountFigure(account: TypedAccount): AccountFigure {
  return isValueAccount(account) ? 'value' : 'balance'
}
