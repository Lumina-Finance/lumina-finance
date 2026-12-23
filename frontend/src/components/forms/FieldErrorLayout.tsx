import type { ReactNode } from 'react'
import { FieldError } from '@/components/forms/FieldError'
import { useErrorPlacement } from '@/components/forms/hooks/useErrorPlacement'
import { joinClassNames } from '@/utils/classNames'

type FieldErrorLayoutProps = {
  /** The label's box, a single element, since the room beside it is measured from it */
  label: ReactNode
  error?: string | false | null
  /** Id for the message, so the field it is about can point to it as its description */
  errorId?: string
  /** Keeps the error under the field even when it fits beside the label, as every date field does, so two dates side by side say their errors in the same place */
  errorUnderField?: boolean
  /** Fades one error out before the next fades in */
  sequential?: boolean
  /** Shown at the end of the label row, such as a suggestion the error takes the place of */
  trailing?: ReactNode
  rowClassName?: string
  /** The field. Left out by a row with no field under it, whose error always stays beside the label */
  children?: ReactNode
}

/**
 * Lays out a field with its label above it and its error opposite the label. An error too long for one line
 * there goes under the field at the field's full width, so the label row stays one line and the field stays
 * level with the one beside it
 */
export function FieldErrorLayout({
  label,
  error,
  errorId,
  errorUnderField = false,
  sequential,
  trailing,
  rowClassName,
  children,
}: FieldErrorLayoutProps) {
  const isMeasured = Boolean(children) && !errorUnderField
  const { rowRef, placement, placementKey } = useErrorPlacement(isMeasured ? error : null)
  const isUnderField = Boolean(children) && (errorUnderField || placement === 'under')
  const isBesideLabel = !isMeasured ? !isUnderField : placement === 'beside'

  // Both places stay mounted, so an error moving on to a shorter or longer one leaves from where it was
  return (
    <>
      <div ref={rowRef} className={joinClassNames('flex min-w-0 justify-between gap-3', rowClassName)}>
        {label}
        <FieldError
          key={placementKey}
          message={isBesideLabel && error}
          id={errorId}
          className="ml-auto min-w-0 shrink"
          sequential={sequential}
        />
        {trailing}
      </div>
      {children && (
        <div className="min-w-0">
          {children}
          <FieldError
            key={placementKey}
            message={isUnderField && error}
            id={errorId}
            className="overflow-hidden text-balance"
            align="left"
            collapse
            sequential={sequential}
          />
        </div>
      )}
    </>
  )
}
