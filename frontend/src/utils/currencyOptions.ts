import type { Currency } from '@/api/currency'
import type { DropdownOption } from '@/components/dropdown/Dropdown'
import { formatCurrencyLabel } from '@/utils/formatCurrency'

/**
 * Builds the options of a dropdown that picks a currency by its code, name and symbol, as sign-up,
 * a new account and the profile's base currency offer them
 */
export function buildCurrencyOptions(currencies: Currency[]): DropdownOption[] {
  return currencies.map((currency) => ({
    value: currency.id,
    label: formatCurrencyLabel(currency),
  }))
}
