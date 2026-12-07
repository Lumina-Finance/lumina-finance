import type { FocusEvent } from 'react'

/**
 * Toggle switch drawn over a visually hidden checkbox with the switch role, so the browser still
 * handles the keyboard and the label that wraps it, which every caller supplies as the row that toggles it
 *
 * The track has no border, so keyboard focus draws the shared ring around it, and the track takes a
 * stronger fill under the pointer and on keyboard focus (`.app-switch` in the stylesheet)
 */
export function Switch({
  id,
  checked,
  disabled,
  busy,
  unavailable,
  describedBy,
  onChange,
  onFocus,
  onBlur,
}: {
  id: string
  checked: boolean
  disabled?: boolean

  /** Announces that the change the switch just made is still saving */
  busy?: boolean

  /**
   * Holds the switch off and draws it faded while it stays focusable, so the reason it is off can reach a
   * keyboard and a screen reader
   */
  unavailable?: boolean
  describedBy?: string
  onChange: (checked: boolean) => void

  /** Where a switch that is unavailable shows its reason on keyboard focus */
  onFocus?: (event: FocusEvent<HTMLInputElement>) => void
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void
}) {
  return (
    <span className="app-switch">
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        aria-busy={busy || undefined}
        aria-disabled={unavailable || undefined}
        aria-describedby={describedBy}
        onFocus={onFocus}
        onBlur={onBlur}
        onChange={(event) => {
          if (!unavailable) onChange(event.target.checked)
        }}
        className="app-switch-input sr-only"
      />
      <span className="app-switch-track" aria-hidden />
      <span className="app-switch-thumb" aria-hidden />
    </span>
  )
}
