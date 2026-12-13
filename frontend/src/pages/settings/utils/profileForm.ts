import { ApiError } from '@/api/auth'
import type { Currency } from '@/api/currency'
import type { UpdateProfilePayload } from '@/api/user'
import type { DropdownOption } from '@/components/dropdown/Dropdown'
import { buildCurrencyOptions } from '@/utils/currencyOptions'

/**
 * The currencies the base currency can be set to, with the chosen one kept by its code until the
 * list arrives, so the field never reads blank while it loads or when it fails
 */
export function buildBaseCurrencyOptions(currencies: Currency[], chosen: string): DropdownOption[] {
  const options = buildCurrencyOptions(currencies)
  if (!chosen || options.some((option) => option.value === chosen)) return options
  return [{ value: chosen, label: chosen }, ...options]
}

/**
 * The server's reason for refusing a new base currency, while the field still shows the currency it
 * refused, or nothing otherwise
 *
 * A save that changes the base currency is refused with 403 only for that currency, since the other
 * fields the server would refuse with 403 are disabled whenever the base currency is
 */
export function getBaseCurrencyRefusal(
  error: unknown,
  sent: UpdateProfilePayload | undefined,
  chosenBaseCurrency: string,
): string | null {
  if (!(error instanceof ApiError) || error.status !== 403) return null
  if (sent?.base_currency === undefined || sent.base_currency !== chosenBaseCurrency) return null
  return error.message
}

/**
 * Says why a changed profile can't be saved yet, or nothing once it can
 */
export function getProfileSaveBlockedReason(firstNameValid: boolean): string | undefined {
  return firstNameValid ? undefined : 'Enter your first name to save'
}
