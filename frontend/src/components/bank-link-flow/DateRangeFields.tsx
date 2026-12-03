import { useRef } from 'react'
import { RANGE_CROSSED_MESSAGE } from '@/components/bank-link-flow/constants'
import type { BankDateRangeState } from '@/components/bank-link-flow/dateRange'
import DateField from '@/components/date-field/DateField'
import { FieldError } from '@/components/forms/FieldError'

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

  /** Why both dates are disabled. Each date shows it under the pointer, on a tap and on keyboard focus */
  disabledReason?: string | null

  /** Eases both dates into their look as they are drawn afresh on locking or unlocking */
  lockSwap?: 'to-locked' | 'to-open' | null
}

/**
 * The From and To dates of a range the user types, such as a bank import's or a data export's, side by
 * side from sm up and one above the other on a phone. Each date's problem is said on its own label row,
 * and a From after To is said on From's as soon as both are whole, since no import or export can cover it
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
  // Each date's label row. A date's disabled reason never covers its label
  const labelRows = { from: useRef<HTMLDivElement>(null), to: useRef<HTMLDivElement>(null) }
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
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map((field) => {
        const id = ids[field.end]
        const errorId = `${id}-error`
        return (
          <div key={field.end} className="flex min-w-0 flex-col gap-1">
            {/* The label takes the line height of a message beside it, so both labels and dates stay level whether or not either end shows one */}
            <div ref={labelRows[field.end]} className="flex items-baseline justify-between gap-3">
              <label htmlFor={id} className="shrink-0 text-xs leading-5" style={{ color: 'var(--app-text-muted)' }}>
                {field.label}
              </label>
              <FieldError message={field.error} id={errorId} sequential />
            </div>
            <DateField
              id={id}
              value={field.value}
              ariaLabel={field.label}
              disabled={disabled}
              disabledReason={disabledReason}
              keepReasonClearOf={labelRows[field.end]}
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
          </div>
        )
      })}
    </div>
  )
}
