import SettingsCard from '@/pages/settings/components/Card'
import SettingsSectionHeader from '@/pages/settings/components/SectionHeader'
import { ADDED_SETTINGS_SECTION_ID } from '@/pages/settings/settingsNavigation'
import type { SettingsSectionSlot } from '@/slots/settingsSection'

/**
 * The section code built on the app adds to Settings, drawn like the sections around it with the
 * build's title above its content on a card
 *
 * The app adds no wording of its own, so the heading is the only text it draws
 *
 * @param section - The title and content the build supplies
 */
export function AddedSection({ section }: { section: SettingsSectionSlot }) {
  const { title, Content } = section

  return (
    <section id={ADDED_SETTINGS_SECTION_ID}>
      <SettingsSectionHeader title={title} />
      <SettingsCard>
        <Content />
      </SettingsCard>
    </section>
  )
}
