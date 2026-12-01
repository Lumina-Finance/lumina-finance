import type { ComponentType } from 'react'

export type SettingsSectionSlot = {
  /** The section's heading, and the label of its entry in Settings' navigation */
  title: string

  /** The section's content, drawn on a card under the heading. It takes no props */
  Content: ComponentType
}

/**
 * The one section code built on the app can add to Settings, after the sections the app draws itself
 *
 * Left null, as here, Settings has no entry and no section for it. The section's controls sit in the
 * page's own order, so they are reached by keyboard and assistive technology like every other
 * section's
 */
export const AddedSettingsSection: SettingsSectionSlot | null = null
