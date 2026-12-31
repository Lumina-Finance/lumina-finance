import type React from 'react'
import { FieldErrorLayout } from '@/components/forms/FieldErrorLayout'

/**
 * Labelled wrapper for one settings control, with room for an accessory beside the label, the
 * control's error opposite it and a hint line beneath the control. It draws the control inside it in
 * the settings page's quiet style, a small label over a larger value written on a line
 */
export default function SettingsField({
  label,
  htmlFor,
  labelAccessory,
  error,
  errorId,
  hint,
  children,
}: {
  label: string
  htmlFor?: string
  labelAccessory?: React.ReactNode
  error?: string | null
  /** Id for the error, so the control can point to it as its description */
  errorId?: string
  hint?: string
  children: React.ReactNode
}) {
  // Plain <div>, not a wrapping <label>. A label wrapper re-dispatches clicks onto
  // the first labelable control inside it, which reopens a Dropdown that just
  // closed on option selection. A field with one fixed control can connect the
  // visual label directly through htmlFor instead
  return (
    <div className="settings-field block min-w-0 space-y-1.5">
      <FieldErrorLayout
        label={
          <div className="flex min-w-0 items-center gap-2">
            {htmlFor ? (
              <label htmlFor={htmlFor} className="settings-field-label block self-start">
                {label}
              </label>
            ) : (
              <span className="settings-field-label block self-start">{label}</span>
            )}
            {labelAccessory}
          </div>
        }
        error={error}
        errorId={errorId}
        rowClassName="items-center"
      >
        <div className="space-y-1.5">{children}</div>
      </FieldErrorLayout>
      {hint && (
        <span className="block text-xs" style={{ color: 'var(--app-text-subtle)' }}>
          {hint}
        </span>
      )}
    </div>
  )
}
