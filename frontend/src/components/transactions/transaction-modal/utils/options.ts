import type { AccountsOverview } from '@/api/accounts'
import type { Currency } from '@/api/currency'
import type { DropdownOption } from '@/components/dropdown/Dropdown'
import { getAccountWriteBlockReason } from '@/components/transactions/utils/createBlockReason'
import { isValueAccount, VALUE_ACCOUNT_REASON } from '@/utils/accountValue'
import { OUTSIDE_ACCOUNT_LABEL, OUTSIDE_ACCOUNT_VALUE } from '@/utils/transfers'

/**
 * Builds account dropdown options, restricted to the transaction's own currency once editing
 *
 * An existing transaction keeps its currency, so only accounts holding that same currency can
 * carry it, while creating a transaction still offers every account and adopts its currency
 *
 * @param storedAccountId - The account an existing transaction sits in. It can always stay there
 */
export function buildAccountOptions(
  selectableAccounts: AccountsOverview[],
  editing: boolean,
  currency: string,
  storedAccountId?: string,
): DropdownOption[] {
  const eligibleAccounts =
    editing && currency ? selectableAccounts.filter((account) => account.currency === currency) : selectableAccounts
  return eligibleAccounts.map((account) =>
    account.id === storedAccountId ? toAccountOption(account) : toWrittenAccountOption(account),
  )
}

export type NamedAccount = Pick<AccountsOverview, 'id' | 'account_type'> & { name?: string }

function toAccountOption(account: NamedAccount): DropdownOption {
  return { value: account.id, label: account.name ?? 'Account' }
}

/** An account a transaction is written to. A property or vehicle takes none, so it is greyed out and says why */
export function toWrittenAccountOption(account: NamedAccount): DropdownOption {
  if (!isValueAccount(account)) return toAccountOption(account)
  return { ...toAccountOption(account), disabled: true, description: VALUE_ACCOUNT_REASON }
}

/**
 * Builds dropdown options for the counterparty-account-recording field: the accounts the user
 * holds, plus a fixed entry for money that left the tracked accounts entirely
 *
 * Unfiltered by currency, unlike the main account field, since recording an account is a fact about
 * where the money went rather than a second leg that must share a currency. Archived accounts are
 * left out, matching the main account field: an archived account takes no new transactions and its
 * existing ones are read-only, so offering it here would be the one place it still accepted work
 */
export function buildCounterpartyAccountOptions(
  accounts: AccountsOverview[],
  recordedAccountId: string,
  isSymmetricTransfer: boolean,
): DropdownOption[] {
  // Money cannot move from an account to itself, so the account holding the transfer is left out
  // rather than offered and then refused
  const eligibleAccounts = accounts.filter((account) => account.id !== recordedAccountId && !account.is_archived)

  // Ticking the checkbox makes this the account the matching transaction is written to, and there
  // is nowhere outside the app to write one, so the entry is not offered there. Nor is an account the
  // server keeps read-only, as it takes no new transaction. Naming one without the checkbox only records
  // where the money went, so the plain list keeps it
  if (isSymmetricTransfer) {
    return eligibleAccounts
      .filter((account) => getAccountWriteBlockReason(account) === undefined)
      .map(toWrittenAccountOption)
  }

  // First, because it is the one answer that is not a search through the account list
  return [{ value: OUTSIDE_ACCOUNT_VALUE, label: OUTSIDE_ACCOUNT_LABEL }, ...eligibleAccounts.map(toAccountOption)]
}

/**
 * Builds currency dropdown options, prepending the selected currency when it is not yet in the loaded list
 */
export function buildCurrencyOptions(currencies: Currency[], selectedCurrency: string) {
  const options = currencies.map((c) => ({ value: c.id, label: c.id }))
  if (selectedCurrency && !options.some((option) => option.value === selectedCurrency)) {
    return [{ value: selectedCurrency, label: selectedCurrency }, ...options]
  }
  return options
}
