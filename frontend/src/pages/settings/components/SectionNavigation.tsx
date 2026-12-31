import { ChevronLeft, ChevronRight, Upload } from 'lucide-react'
import { IconLabel } from '@/components/IconLabel'
import ExportAllDataButton from '@/pages/settings/components/ExportAllDataButton'
import MigrateButton from '@/pages/settings/components/MigrateButton'
import {
  groupSettingsSections,
  type SettingsSection,
  type SettingsSectionId,
} from '@/pages/settings/settingsNavigation'

type DataButtonsProps = {
  onMigrateSelect: () => void
  exporting: boolean
  onExportSelect: () => void
}

type SettingsDesktopNavigationProps = DataButtonsProps & {
  sections: SettingsSection[]
  activeSection: SettingsSectionId
  onSectionSelect: (id: SettingsSectionId) => void
}

type SettingsSectionIndexProps = DataButtonsProps & {
  sections: SettingsSection[]
  // The section the reader just came back from. Its row takes the focus
  cameFrom: string | null
  onSectionSelect: (id: SettingsSectionId) => void
}

/** Moves the focus to a button as it is drawn, leaving the page where it is */
function focusInPlace(button: HTMLButtonElement | null) {
  button?.focus({ preventScroll: true })
}

/**
 * The Migrate and Export all data buttons, set apart from the sections on every screen size
 */
function DataButtons({ onMigrateSelect, exporting, onExportSelect }: DataButtonsProps) {
  return (
    <>
      <MigrateButton onMigrate={onMigrateSelect}>
        <IconLabel>
          <Upload size={17} strokeWidth={1.75} className="shrink-0" aria-hidden />
          Migrate
        </IconLabel>
      </MigrateButton>
      <ExportAllDataButton exporting={exporting} onExport={onExportSelect} />
    </>
  )
}

/**
 * Renders the wide screen's group tabs across the top of the settings area, one tab per group, with Migrate
 * and Export all data at the bar's right end. Choosing a group shows its sections from the first one
 */
export function SettingsDesktopGroupTabs({
  sections,
  activeSection,
  onSectionSelect,
  ...dataButtons
}: SettingsDesktopNavigationProps) {
  const groups = groupSettingsSections(sections)
  const activeGroup =
    groups.find((group) => group.sections.some((section) => section.id === activeSection)) ?? groups[0]

  return (
    <div className="settings-tabs hidden min-[1200px]:flex">
      <nav className="flex items-end gap-1" aria-label="Settings groups">
        {groups.map((group) => {
          const Icon = group.icon
          const isActive = group.id === activeGroup.id
          return (
            <button
              key={group.id}
              type="button"
              className="settings-tab"
              aria-current={isActive ? 'page' : undefined}
              onClick={() => {
                if (!isActive) onSectionSelect(group.sections[0].id)
              }}
            >
              <IconLabel>
                <Icon size={17} strokeWidth={isActive ? 2 : 1.75} className="shrink-0" aria-hidden />
                {group.label}
              </IconLabel>
            </button>
          )
        })}
      </nav>
      <div className="settings-tabs-actions">
        <DataButtons {...dataButtons} />
      </div>
    </div>
  )
}

/**
 * Renders the narrow screen's list of sections, one full-width row each under its group heading, each
 * opening its section on its own, then Migrate and Export all data
 */
export function SettingsSectionIndex({
  sections,
  cameFrom,
  onSectionSelect,
  ...dataButtons
}: SettingsSectionIndexProps) {
  return (
    <nav className="space-y-6" aria-label="Settings sections">
      {groupSettingsSections(sections).map((group) => (
        <div key={group.id} role="group" aria-labelledby={`settings-index-group-${group.id}`}>
          <p id={`settings-index-group-${group.id}`} className="settings-group-label px-1">
            {group.label}
          </p>
          <div className="settings-index-list">
            {group.sections.map((section) => {
              const Icon = section.icon
              return (
                <button
                  key={section.id}
                  ref={section.id === cameFrom ? focusInPlace : undefined}
                  type="button"
                  className="settings-index-row"
                  onClick={() => onSectionSelect(section.id)}
                >
                  <span className="settings-index-icon" aria-hidden>
                    <Icon size={18} strokeWidth={1.75} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{section.label}</span>
                  <ChevronRight
                    size={18}
                    className="shrink-0"
                    style={{ color: 'var(--app-text-subtle)' }}
                    aria-hidden
                  />
                </button>
              )
            })}
          </div>
        </div>
      ))}
      <div className="space-y-0.5">
        <DataButtons {...dataButtons} />
      </div>
    </nav>
  )
}

/**
 * The narrow screen's way back from a section to the list of sections. It takes the focus when the reader opened
 * the section from the list, since the row they pressed has left the page
 */
export function SettingsBackLink({ takesFocus, onBack }: { takesFocus: boolean; onBack: () => void }) {
  return (
    <button ref={takesFocus ? focusInPlace : undefined} type="button" className="settings-back-link" onClick={onBack}>
      <IconLabel>
        <ChevronLeft size={18} className="shrink-0" aria-hidden />
        Settings
      </IconLabel>
    </button>
  )
}
