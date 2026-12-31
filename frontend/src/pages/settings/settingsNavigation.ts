import {
  ArrowLeftRight,
  Landmark,
  LifeBuoy,
  Link2,
  ListOrdered,
  Puzzle,
  Shield,
  Store,
  Tag,
  Tags,
  Trash2,
  User as UserIcon,
  type LucideIcon,
} from 'lucide-react'
import { offersBankSync, type BankProvidersResponse } from '@/api/bank-sync'
import type { FeatureCoverState } from '@/components/feature-cover/useFeatureCover'
import { AddedSettingsSection, type SettingsSectionSlot } from '@/slots/settingsSection'

export const ADDED_SETTINGS_SECTION_ID = 'added-section'

export type SettingsSectionId =
  | 'profile'
  | 'security'
  | 'delete-profile'
  | 'runway'
  | 'bank-connections'
  | 'categories'
  | 'merchants'
  | 'tags'
  | 'import-rules'
  | 'tax-advantaged-categories'
  | typeof ADDED_SETTINGS_SECTION_ID

export type SettingsGroupId = 'account' | 'planning' | 'transactions' | 'connections'

export type SettingsSection = {
  id: SettingsSectionId
  label: string
  icon: LucideIcon
  group: SettingsGroupId
}

export type SettingsGroup = {
  id: SettingsGroupId
  label: string
  icon: LucideIcon
  sections: SettingsSection[]
}

const GROUPS: Record<SettingsGroupId, { label: string; icon: LucideIcon }> = {
  account: { label: 'Account', icon: UserIcon },
  planning: { label: 'Planning', icon: LifeBuoy },
  transactions: { label: 'Transactions', icon: ArrowLeftRight },
  connections: { label: 'Connections', icon: Link2 },
}

const APP_SETTINGS_SECTIONS: SettingsSection[] = [
  { id: 'profile', label: 'Profile', icon: UserIcon, group: 'account' },
  { id: 'security', label: 'Security', icon: Shield, group: 'account' },
  { id: 'delete-profile', label: 'Delete profile', icon: Trash2, group: 'account' },
  { id: 'runway', label: 'Runway', icon: LifeBuoy, group: 'planning' },
  { id: 'tax-advantaged-categories', label: 'Tax-advantaged categories', icon: Landmark, group: 'planning' },
  { id: 'categories', label: 'Categories', icon: Tag, group: 'transactions' },
  { id: 'merchants', label: 'Merchants', icon: Store, group: 'transactions' },
  { id: 'tags', label: 'Tags', icon: Tags, group: 'transactions' },
  { id: 'import-rules', label: 'Import rules', icon: ListOrdered, group: 'connections' },
  { id: 'bank-connections', label: 'Bank connections', icon: Link2, group: 'connections' },
]

/**
 * The sections the app draws, then the one code built on the app adds, if any. The added section joins
 * the Connections group
 *
 * @param added - The section a build supplies, null where it supplies none
 */
export function buildSettingsSections(added: SettingsSectionSlot | null): SettingsSection[] {
  if (added === null) return APP_SETTINGS_SECTIONS
  return [
    ...APP_SETTINGS_SECTIONS,
    { id: ADDED_SETTINGS_SECTION_ID, label: added.title, icon: Puzzle, group: 'connections' },
  ]
}

export const SETTINGS_SECTIONS = buildSettingsSections(AddedSettingsSection)

/**
 * Sorts the shown sections into their groups, in the groups' fixed order, leaving out a group with
 * no section shown
 */
export function groupSettingsSections(sections: readonly SettingsSection[]): SettingsGroup[] {
  return (Object.keys(GROUPS) as SettingsGroupId[]).flatMap((id) => {
    const grouped = sections.filter((section) => section.group === id)
    return grouped.length > 0 ? [{ id, ...GROUPS[id], sections: grouped }] : []
  })
}

/**
 * The sections the settings page shows. Bank connections shows only while the deployment offers bank
 * sync to the user, as the account page's bank link section does. Wherever it offers none, settings
 * leaves Bank connections out, unless the build's screen covers the section.
 * While the build waits to learn whether to cover it, the section stays out of the list, and a link
 * to it opens it once it joins
 *
 * @param providers - The deployment's providers and whether the user may link, undefined until read
 * @param bankSyncCover - Whether the section shows as it is, waits, or shows the build's screen
 */
export function listSettingsSections(
  providers: BankProvidersResponse | undefined,
  bankSyncCover: FeatureCoverState['status'],
): SettingsSection[] {
  const showsBankConnections = bankSyncCover === 'covered' || (bankSyncCover === 'shown' && offersBankSync(providers))
  return showsBankConnections
    ? SETTINGS_SECTIONS
    : SETTINGS_SECTIONS.filter((section) => section.id !== 'bank-connections')
}
