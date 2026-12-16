import type { ReactNode } from 'react'

interface SettingsSummaryRowProps {
  icon: ReactNode
  title: ReactNode
  detail?: ReactNode
  action?: ReactNode
  // Shown under the row's text when the row is opened, such as the password fields
  children?: ReactNode
}

/**
 * One row of the Security list: a small icon, the setting's name with its state under it, and one button.
 * Anything the row opens, such as fields to fill in, sits under the name and the button
 */
export function SettingsSummaryRow({ icon, title, detail, action, children }: SettingsSummaryRowProps) {
  return (
    <div className="settings-summary-row">
      <span className="settings-summary-icon" aria-hidden>
        {icon}
      </span>
      <div className="min-w-0 space-y-0.5">
        <h3 className="settings-summary-title">{title}</h3>
        {detail && <div className="settings-summary-detail">{detail}</div>}
      </div>
      {action ?? <span />}
      {children && <div className="settings-summary-body">{children}</div>}
    </div>
  )
}
