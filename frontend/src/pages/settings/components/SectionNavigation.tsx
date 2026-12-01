import type { RefObject } from 'react'
import { ChevronDown, Upload } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { IconLabel } from '@/components/IconLabel'
import ExportAllDataButton from '@/pages/settings/components/ExportAllDataButton'
import MigrateButton from '@/pages/settings/components/MigrateButton'
import type { SettingsSection, SettingsSectionId } from '@/pages/settings/settingsNavigation'

type SettingsSectionButtonProps = {
  section: SettingsSection
  activeSection: SettingsSectionId
  onSelect: (id: SettingsSectionId) => void
}

type SettingsMobileSectionMenuProps = {
  sections: SettingsSection[]
  activeSection: SettingsSectionId
  activeSettingsSection: SettingsSection
  menuOpen: boolean
  menuStuck: boolean
  sentinelRef: RefObject<HTMLDivElement | null>
  menuRef: RefObject<HTMLDivElement | null>
  onMenuToggle: () => void
  onSectionSelect: (id: SettingsSectionId) => void
  onMigrateSelect: () => void
  exporting: boolean
  onExportSelect: () => void
}

type SettingsDesktopSectionSidebarProps = {
  sections: SettingsSection[]
  activeSection: SettingsSectionId
  onSectionSelect: (id: SettingsSectionId) => void
  onMigrateSelect: () => void
  exporting: boolean
  onExportSelect: () => void
}

/**
 * Renders one settings navigation row with the section icon and active state
 */
function SettingsSectionButton({ section, activeSection, onSelect }: SettingsSectionButtonProps) {
  const Icon = section.icon
  const isActive = activeSection === section.id

  return (
    <button
      type="button"
      onClick={() => onSelect(section.id)}
      className={`app-nav-link ${isActive ? 'app-nav-link-active' : ''}`}
      aria-current={isActive ? 'true' : undefined}
    >
      <IconLabel>
        <Icon size={17} strokeWidth={isActive ? 2 : 1.75} className="shrink-0" aria-hidden />
        {section.label}
      </IconLabel>
    </button>
  )
}

/**
 * Renders the sticky compact settings section menu
 */
export function SettingsMobileSectionMenu({
  sections,
  activeSection,
  activeSettingsSection,
  menuOpen,
  menuStuck,
  sentinelRef,
  menuRef,
  onMenuToggle,
  onSectionSelect,
  onMigrateSelect,
  exporting,
  onExportSelect,
}: SettingsMobileSectionMenuProps) {
  const ActiveSettingsIcon = activeSettingsSection.icon

  return (
    <>
      <div ref={sentinelRef} aria-hidden className="h-px min-[1200px]:hidden" />
      <div className="settings-mobile-section-menu-lock-spacer hidden min-[1200px]:hidden" aria-hidden />

      <div
        className="settings-mobile-section-menu-shell sticky top-0 z-20 -mx-2 -mt-2 mb-4 min-h-[3.25rem] px-2 pt-2 min-[1050px]:-mt-5 min-[1050px]:min-h-16 min-[1050px]:pt-5 min-[1200px]:hidden"
        style={{
          background: 'color-mix(in srgb, var(--app-bg) 72%, transparent)',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
        }}
      >
        <div
          ref={menuRef}
          className={`relative transition-[margin-right] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${menuStuck ? 'max-[1050px]:mr-16' : 'max-[1050px]:mr-0'}`}
        >
          <button
            type="button"
            className="relative flex h-11 w-full items-center gap-2 rounded-xl border bg-[var(--app-surface-soft)] px-4 text-left font-medium shadow-sm transition-colors hover:bg-[var(--app-accent-soft)]"
            style={{
              borderColor: 'var(--app-border)',
              color: 'var(--app-text)',
            }}
            aria-expanded={menuOpen}
            aria-controls="settings-mobile-section-menu"
            onClick={onMenuToggle}
          >
            <IconLabel className="min-w-0 flex-1">
              <ActiveSettingsIcon size={18} aria-hidden className="shrink-0" />
              <span className="min-w-0 truncate">{activeSettingsSection.label}</span>
            </IconLabel>
            <ChevronDown
              size={18}
              aria-hidden
              className={`shrink-0 transition-transform ${menuOpen ? 'rotate-180' : ''}`}
            />
          </button>

          <AnimatePresence>
            {menuOpen && (
              <motion.div
                id="settings-mobile-section-menu"
                initial={{ opacity: 0, y: -6, scale: 0.99 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.99 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                className="absolute left-0 right-0 top-[calc(100%+0.5rem)] overflow-hidden rounded-xl border p-1 shadow-lg"
                style={{
                  background: 'var(--app-surface-soft)',
                  borderColor: 'var(--app-border)',
                }}
              >
                <nav className="space-y-0.5" aria-label="Settings sections">
                  {sections.map((section) => (
                    <SettingsSectionButton
                      key={section.id}
                      section={section}
                      activeSection={activeSection}
                      onSelect={onSectionSelect}
                    />
                  ))}
                  <MigrateButton onMigrate={onMigrateSelect}>
                    <IconLabel>
                      <Upload size={17} strokeWidth={1.75} className="shrink-0" aria-hidden />
                      Migrate
                    </IconLabel>
                  </MigrateButton>
                  <ExportAllDataButton exporting={exporting} onExport={onExportSelect} />
                </nav>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </>
  )
}

/**
 * Renders the desktop settings section sidebar
 */
export function SettingsDesktopSectionSidebar({
  sections,
  activeSection,
  onSectionSelect,
  onMigrateSelect,
  exporting,
  onExportSelect,
}: SettingsDesktopSectionSidebarProps) {
  return (
    <aside className="hidden w-[260px] self-stretch min-[1200px]:grid min-[1200px]:min-h-[calc(100vh-3rem)] min-[1200px]:grid-rows-[auto_minmax(0,1fr)_auto]">
      <nav className="settings-desktop-section-nav sticky top-6 row-start-1 space-y-0.5" aria-label="Settings sections">
        {sections.map((section) => (
          <SettingsSectionButton
            key={section.id}
            section={section}
            activeSection={activeSection}
            onSelect={onSectionSelect}
          />
        ))}
      </nav>
      <div className="sticky bottom-6 row-start-3 space-y-0.5">
        <MigrateButton onMigrate={onMigrateSelect}>
          <IconLabel>
            <Upload size={17} strokeWidth={1.75} className="shrink-0" aria-hidden />
            Migrate
          </IconLabel>
        </MigrateButton>
        <ExportAllDataButton exporting={exporting} onExport={onExportSelect} />
      </div>
    </aside>
  )
}
