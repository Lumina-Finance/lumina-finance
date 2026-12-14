import type React from 'react'

/**
 * Card surface every settings pane sits on, kept shrinkable so long values inside cannot
 * stretch the grid column it lives in. Fields inside flow into more columns as the card widens
 */
export default function SettingsCard({ children }: { children: React.ReactNode }) {
  return <div className="settings-card">{children}</div>
}
