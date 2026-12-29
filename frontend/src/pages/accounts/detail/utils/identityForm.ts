import {
  ACCOUNT_NOTES_MAX_LENGTH,
  ACCOUNT_NOTES_TOO_LONG_MESSAGE,
  type Account,
  type UpdateAccountPayload,
} from '@/api/accounts'
import type { Currency } from '@/api/currency'
import type { TaxAdvantagedCategory } from '@/api/tax-advantaged-categories'
import type { DropdownOption } from '@/components/dropdown/Dropdown'
import { isValueAccount } from '@/utils/accountValue'
import { findCurrencyExponent, fromMinorUnits, isValidMoneyInput, toMinorUnits } from '@/utils/moneyInput'

export interface IdentityFormValues {
  name: string
  institution_id: string
  notes: string
  tax_advantaged_category_id: string
  credit_limit: string
  is_archived: boolean
}

export type IdentityFieldErrors = Partial<Record<keyof IdentityFormValues, string>>

/**
 * The tax-advantaged categories an individually owned account can be linked to, in its own currency
 *
 * A property or vehicle takes no new link, so one linked before that was refused is offered only the link it has
 */
export function buildTaxAdvantagedCategoryOptions(
  account: Pick<Account, 'account_type' | 'currency' | 'tax_advantaged_category_id'>,
  taxAdvantagedCategories: readonly Pick<TaxAdvantagedCategory, 'id' | 'name' | 'group_id' | 'currency'>[],
): DropdownOption[] {
  const linkable = taxAdvantagedCategories.filter(
    (plan) =>
      plan.group_id === null &&
      plan.currency === account.currency &&
      (!isValueAccount(account) || plan.id === account.tax_advantaged_category_id),
  )
  return [{ value: '', label: 'None' }, ...linkable.map((plan) => ({ value: plan.id, label: plan.name }))]
}

/**
 * Creates form state from the backend account shape while keeping optional links editable as blank fields
 *
 * The credit limit is left blank when the account's currency is not in the table, since the stored
 * amount can only be turned into text through that currency's decimal places
 */
export function createIdentityFormValues(account: Account, currencies: Currency[]): IdentityFormValues {
  const creditLimitExponent = findCurrencyExponent(currencies, account.currency)

  return {
    name: account.name,
    institution_id: account.institution?.id ?? '',
    notes: account.notes ?? '',
    tax_advantaged_category_id: account.tax_advantaged_category_id ?? '',
    credit_limit: creditLimitExponent === null ? '' : fromMinorUnits(account.credit_limit, creditLimitExponent),
    is_archived: account.is_archived,
  }
}

/**
 * Validates fields that can break backend account updates before the mutation is submitted
 */
export function getIdentityFieldErrors(form: IdentityFormValues, isRevolving: boolean): IdentityFieldErrors {
  const errors: IdentityFieldErrors = {}
  if (!form.name.trim()) errors.name = 'Name is required.'
  else if (form.name.trim().length > 256) errors.name = 'Name must be 256 characters or less.'
  if (form.notes.trim().length > ACCOUNT_NOTES_MAX_LENGTH) {
    errors.notes = ACCOUNT_NOTES_TOO_LONG_MESSAGE
  }
  if (isRevolving && !isValidMoneyInput(form.credit_limit)) {
    errors.credit_limit = 'Credit limit must be zero or higher.'
  }
  return errors
}

/**
 * Returns why Save changes is held back on a read-only account, or null while it can save
 *
 * Its fields are held back, so the only change Save can carry is archiving or bringing it back
 */
export function getReadOnlySaveReason(account: Account, form: IdentityFormValues): string | null {
  if (!account.read_only_reason || form.is_archived !== account.is_archived) return null
  return account.read_only_reason
}

/**
 * Builds the update payload with only fields the account type is allowed to send
 *
 * The credit limit is left out entirely when the account's currency is not in the table. The field is
 * blank in that state, and a blank converts to null, so sending it would clear a stored limit that the
 * user was never shown
 */
export function getIdentityUpdatePayload({
  form,
  isRevolving,
  canLinkTaxAdvantagedCategory,
  currencies,
  accountCurrency,
}: {
  form: IdentityFormValues
  isRevolving: boolean
  canLinkTaxAdvantagedCategory: boolean
  currencies: Currency[]
  accountCurrency: string
}): UpdateAccountPayload {
  const creditLimitExponent = findCurrencyExponent(currencies, accountCurrency)

  return {
    name: form.name.trim(),
    institution_id: form.institution_id || null,
    notes: form.notes.trim() || null,
    is_archived: form.is_archived,
    ...(isRevolving && creditLimitExponent !== null
      ? { credit_limit: toMinorUnits(form.credit_limit, creditLimitExponent) }
      : {}),
    ...(canLinkTaxAdvantagedCategory ? { tax_advantaged_category_id: form.tax_advantaged_category_id || null } : {}),
  }
}
