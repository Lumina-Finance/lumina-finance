/**
 * Tests which settings sections show, so a rewrite catches Bank connections shown where the deployment
 * offers the user no bank sync, an entry shown for a section nothing supplied, or the section a build
 * adds missing from the navigation or placed among the sections the app draws
 */
import { describe, expect, it, vi } from 'vitest'
import { createProviders } from '@tests/pages/accounts/detail/components/bank-link/fixtures'
import {
  ADDED_SETTINGS_SECTION_ID,
  buildSettingsSections,
  listSettingsSections,
  SETTINGS_SECTIONS,
} from '@/pages/settings/settingsNavigation'

// Held at nothing supplied, so these tests give the same answer in a build that fills the slot
vi.mock('@/slots/settingsSection', () => ({ AddedSettingsSection: null }))

describe('the Import rules section', () => {
  it('sits after Tags and before Tax-advantaged categories, whichever way the sections are listed', () => {
    const ids = listSettingsSections(createProviders(), 'shown').map((section) => section.id)

    expect(ids.indexOf('import-rules')).toBe(ids.indexOf('tags') + 1)
    expect(ids.indexOf('tax-advantaged-categories')).toBe(ids.indexOf('import-rules') + 1)
  })
})

describe('settings sections', () => {
  const withoutBankConnections = SETTINGS_SECTIONS.filter((section) => section.id !== 'bank-connections')

  it('shows every section while the deployment offers bank sync to the user', () => {
    expect(listSettingsSections(createProviders(), 'shown')).toEqual(SETTINGS_SECTIONS)
  })

  it('shows the sections as they are without bank sync when no provider is enabled', () => {
    expect(listSettingsSections(createProviders({ providers: [] }), 'shown')).toEqual(withoutBankConnections)
  })

  it('shows the sections as they are without bank sync when the bank-linking check refuses the user', () => {
    expect(listSettingsSections(createProviders({ may_link: false }), 'shown')).toEqual(withoutBankConnections)
  })

  it('keeps Bank connections for a refused user when the build covers the section with its own screen', () => {
    expect(listSettingsSections(createProviders({ may_link: false }), 'covered')).toEqual(SETTINGS_SECTIONS)
  })

  it('leaves out Bank connections while the build waits to learn whether to cover it, so a link to it scrolls once it is drawn', () => {
    expect(listSettingsSections(createProviders(), 'pending')).toEqual(withoutBankConnections)
  })

  it('leaves out Bank connections until the providers are read, so it never shows for a moment without bank sync', () => {
    expect(listSettingsSections(undefined, 'shown')).toEqual(withoutBankConnections)
  })
})

describe('the section a build adds', () => {
  const added = { title: 'Notes', Content: () => null }

  it('has no entry in a build that supplies none', () => {
    const ids = listSettingsSections(createProviders(), 'shown').map((section) => section.id)

    expect(ids).not.toContain(ADDED_SETTINGS_SECTION_ID)
    expect(buildSettingsSections(null).map((section) => section.id)).toEqual(ids)
  })

  it('gets one entry labelled with its title, after the sections the app draws', () => {
    const sections = buildSettingsSections(added)

    expect(sections.slice(0, -1)).toEqual(SETTINGS_SECTIONS)
    expect(sections.at(-1)).toMatchObject({ id: ADDED_SETTINGS_SECTION_ID, label: 'Notes' })
    expect(sections.filter((section) => section.id === ADDED_SETTINGS_SECTION_ID)).toHaveLength(1)
  })
})
