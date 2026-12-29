import { MUST_BE_ZERO_OR_HIGHER_MESSAGE } from '@/pages/accounts/components/new-account-prompt/startingBalance'
import { fromMinorUnits, isValidMoneyInput, toMinorUnits } from '@/utils/moneyInput'
import type { FieldProblems } from '@/utils/refusedSubmit'

export const UPDATE_VALUE_INPUT_ID = 'account-value'
export const UPDATE_VALUE_ERROR_ID = 'account-value-error'

export const UPDATE_VALUE_FIELDS = ['value'] as const
export const UPDATE_VALUE_CONTROL_IDS = { value: UPDATE_VALUE_INPUT_ID }

/**
 * What the field starts with: the current value to correct, or nothing for an account with none yet
 *
 * @param currentValue - The account's current value in minor units
 * @param exponent - The account currency's minor-unit exponent
 */
export function getInitialValueText(currentValue: number, exponent: number): string {
  return currentValue > 0 ? fromMinorUnits(currentValue, exponent) : ''
}

/**
 * What stops Update from going ahead: text that isn't zero or higher, a blank field, or the value the
 * account already has. Saving that one would record nothing
 *
 * @param typedMinus - Whether the field's last refused text held a minus
 * @param text - What the field holds
 * @param currentValue - The account's current value in minor units
 * @param exponent - The account currency's minor-unit exponent
 */
export function getUpdateValueProblems(
  typedMinus: boolean,
  text: string,
  currentValue: number,
  exponent: number,
): FieldProblems<(typeof UPDATE_VALUE_FIELDS)[number]> {
  if (typedMinus || !isValidMoneyInput(text)) return { value: MUST_BE_ZERO_OR_HIGHER_MESSAGE }

  const value = toMinorUnits(text, exponent)
  if (value === null) return { value: 'Please enter a value' }
  return value === currentValue ? { value: 'Must differ from the current value' } : {}
}
