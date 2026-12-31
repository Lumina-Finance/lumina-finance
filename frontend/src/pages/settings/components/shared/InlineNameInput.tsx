import type { InputHTMLAttributes } from 'react'

/**
 * The name field a tag, merchant or category row turns into while it's renamed, drawn like the settings
 * page's other fields: a soft fill with a line under it that turns the accent colour while typing
 *
 * It keeps the row's height, so the list doesn't jump when a row opens for editing
 */
export default function InlineNameInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'className'>) {
  return (
    <div className="settings-field settings-field-compact min-w-0">
      <input {...props} className="app-input" />
    </div>
  )
}
