import type React from 'react'

/**
 * Labelled wrapper for one settings control, with room for an accessory beside the label and
 * a hint line beneath the control
 */
export default function SettingsField({
  label,
  htmlFor,
  labelAccessory,
  hint,
  children,
}: {
  label: string
  htmlFor?: string
  labelAccessory?: React.ReactNode
  hint?: string
  children: React.ReactNode
}) {
  // Plain <div>, not a wrapping <label>. A label wrapper re-dispatches clicks onto
  // the first labelable control inside it, which reopens a Dropdown that just
  // closed on option selection. A field with one fixed control can connect the
  // visual label directly through htmlFor instead
  return (
    <div className="space-y-1.5 block">
      {/* The label keeps its one line at the top of the row, level with the first line of a message beside it,
          such as a field's error, and the message wraps instead */}
      <div className="flex items-center gap-2">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="app-label block shrink-0 self-start">
            {label}
          </label>
        ) : (
          <span className="app-label block shrink-0 self-start">{label}</span>
        )}
        {labelAccessory}
      </div>
      {children}
      {hint && (
        <span className="block text-xs" style={{ color: 'var(--app-text-subtle)' }}>
          {hint}
        </span>
      )}
    </div>
  )
}
