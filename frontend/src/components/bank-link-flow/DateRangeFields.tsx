import { useRef } from 'react'
import { RANGE_CROSSED_MESSAGE } from '@/components/bank-link-flow/constants'
import type { BankDateRangeState } from '@/components/bank-link-flow/dateRange'
import DateField from '@/components/date-field/DateField'
import { FieldErrorLayout } from '@/components/forms/FieldErrorLayout'
import { useDisabledReason } from '@/hooks/useDisabledReason'

type BankDateRangeFieldsProps = {
  dateRange: BankDateRangeState

  /** The id each date's field takes. A refused press focuses the field by it */
  ids: { from: string; to: string }

  /** What a refused press, or leaving a date, found wrong with each end */
  errors: { from?: string; to?: string }

  /** Told when focus leaves a date, so a date left wrong is marked before any press */
  onBlur: (end: 'from' | 'to') => void

  /** Told after each change whether a date is begun but not finished, for a range whose ends may be left empty */
  onPartlyTyped?: (end: 'from' | 'to', isPartlyTyped: boolean) => void
  disabled: boolean

  /** Why both dates are disabled. One tooltip shows it, hung from whichever date is under the pointer, tapped or focused */
  disabledReason?: string | null

  /** Eases both dates and their labels into their look as they are drawn afresh on locking or unlocking */
  lockSwap?: 'to-locked' | 'to-open' | null
}

/**
 * The From and To dates of a range the user types, such as a bank import's or a data export's, side by
 * side from sm up and one above the other on a phone. Each date's problem is said under
 * it, and a From after To is said under From as soon as both are whole, since no import or export can cover it
 */
export function BankDateRangeFields({
  dateRange,
  ids,
  errors,
  onBlur,
  onPartlyTyped,
  disabled,
  disabledReason,
  lockSwap,
}: BankDateRangeFieldsProps) {
  const fromError = errors.from ?? (dateRange.crossed ? RANGE_CROSSED_MESSAGE : undefined)
  // Both dates with their labels. The disabled reason explains both dates, so it never covers either
  const datesRef = useRef<HTMLDivElement>(null)
  // One reason for both dates, hung from the edge of whichever date shows it. Moving from one date to the other
  // moves the one tooltip, never fading a second copy in over the first. It rises above the dates while there is
  // room, since a reason such as the export's names the tickbox below them
  const reason = useDisabledReason(disabled ? disabledReason : null, undefined, datesRef, true, false, true)
  const fields = [
    {
      end: 'from',
      label: 'From',
      value: dateRange.from,
      onChange: dateRange.setFrom,
      error: fromError,
      isDateDisabled: dateRange.isFromDisabled,
      getDateDisabledReason: dateRange.getFromDisabledReason,
    },
    {
      end: 'to',
      label: 'To',
      value: dateRange.to,
      onChange: dateRange.setTo,
      error: errors.to,
      isDateDisabled: dateRange.isToDisabled,
      getDateDisabledReason: dateRange.getToDisabledReason,
    },
  ] as const

  return (
    <div ref={datesRef} className="grid gap-3 sm:grid-cols-2">
      {fields.map((field) => {
        const id = ids[field.end]
        const errorId = `${id}-error`
        return (
          <div key={field.end} className="flex min-w-0 flex-col gap-1">
            <FieldErrorLayout
              label={
                <label
                  htmlFor={id}
                  data-lock-swap={lockSwap ?? undefined}
                  className={`app-date-range-label shrink-0 text-xs leading-5 ${disabled && disabledReason ? 'opacity-60' : ''}`}
                  style={{ color: 'var(--app-text-muted)' }}
                >
                  {field.label}
                </label>
              }
              error={field.error}
              errorId={errorId}
              errorUnderField
              sequential
              rowClassName="items-baseline"
            >
              <DateField
                id={id}
                value={field.value}
                ariaLabel={field.label}
                disabled={disabled}
                disabledReason={reason}
                lockSwap={lockSwap}
                error={Boolean(field.error)}
                describedById={field.error ? errorId : undefined}
                isDateDisabled={field.isDateDisabled}
                getDateDisabledReason={field.getDateDisabledReason}
                onChange={(value, isPartlyTyped) => {
                  field.onChange(value)
                  onPartlyTyped?.(field.end, isPartlyTyped)
                }}
                onBlur={() => onBlur(field.end)}
              />
            </FieldErrorLayout>
          </div>
        )
      })}
      {reason.tooltip}
    </div>
  )
}
