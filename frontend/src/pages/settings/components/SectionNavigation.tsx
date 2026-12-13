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
  onSectionSelect: (id: SettingsSectionId) => void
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
 * Renders the wide screen's secondary menu, one entry per group, with Migrate and Export all data at the
 * bottom of the screen in one place whichever group is shown. Choosing a group shows its sections from
 * the first one
 */
export function SettingsDesktopGroupSidebar({
  sections,
  activeSection,
  onSectionSelect,
  ...dataButtons
}: SettingsDesktopNavigationProps) {
  const groups = groupSettingsSections(sections)
  const activeGroup =
    groups.find((group) => group.sections.some((section) => section.id === activeSection)) ?? groups[0]

  return (
    <aside className="hidden w-[220px] self-stretch min-[1200px]:flex min-[1200px]:flex-col">
      <nav className="sticky top-6 space-y-0.5" aria-label="Settings groups">
        {groups.map((group) => {
          const Icon = group.icon
          const isActive = group.id === activeGroup.id
          return (
            <button
              key={group.id}
              type="button"
              className={`app-nav-link ${isActive ? 'app-nav-link-active' : ''}`}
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
      {/* Held 24 pixels above the bottom of the screen, whatever the shown group's length or the page's
          scroll, since the menu's column reaches at least that far down. They sit in the page's own flow
          rather than fixed to the screen, so they fade in with the rest of the page when it opens. A fixed
          box would measure against the page's moving layer during that fade and appear only after it */}
      <div className="sticky bottom-6 mt-auto space-y-0.5 pt-6">
        <DataButtons {...dataButtons} />
      </div>
    </aside>
  )
}

/**
 * Renders the narrow screen's list of sections, one full-width row each under its group heading, each
 * opening its section on its own, then Migrate and Export all data
 */
export function SettingsSectionIndex({ sections, onSectionSelect, ...dataButtons }: SettingsSectionIndexProps) {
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
 * The narrow screen's way back from a section to the list of sections
 */
export function SettingsBackLink({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="settings-back-link" onClick={onBack}>
      <IconLabel>
        <ChevronLeft size={18} className="shrink-0" aria-hidden />
        Settings
      </IconLabel>
    </button>
  )
}
