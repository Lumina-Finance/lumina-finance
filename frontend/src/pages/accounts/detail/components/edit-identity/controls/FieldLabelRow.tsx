import type { ReactNode } from 'react'
import { FieldErrorLayout } from '@/components/forms/FieldErrorLayout'

type AccountIdentityFieldLabelRowProps = {
  label: ReactNode
  htmlFor?: string
  error?: string
  errorId?: string

  /** Fades one error out before the next fades in, since the row's width has room for only one */
  sequential?: boolean
  /** The field. An error too long for the label row goes under it */
  children?: ReactNode
}

/**
 * Keeps validation feedback aligned with labels without shifting the field below
 */
export function AccountIdentityFieldLabelRow({
  label,
  htmlFor,
  error,
  errorId,
  sequential,
  children,
}: AccountIdentityFieldLabelRowProps) {
  return (
    <FieldErrorLayout
      label={
        <label htmlFor={htmlFor} className="app-label block min-w-0 text-[0.9375rem] leading-5">
          {label}
        </label>
      }
      error={error}
      errorId={errorId}
      sequential={sequential}
      rowClassName="mb-1.5 items-start"
    >
      {children}
    </FieldErrorLayout>
  )
}
