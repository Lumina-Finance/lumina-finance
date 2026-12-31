/**
 * Covers how the section a build adds to Settings is reached and drawn
 *
 * These tests catch the entry missing from the desktop group menu or the narrow screen's list, the section drawn
 * without its title as its heading, its controls missing from the page or put out of the tab order, and
 * the app adding wording of its own around what the build supplies
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { vi } from 'vitest'
import { AddedSection } from '@/pages/settings/components/AddedSection'
import { SettingsDesktopGroupTabs, SettingsSectionIndex } from '@/pages/settings/components/SectionNavigation'
import {
  ADDED_SETTINGS_SECTION_ID,
  buildSettingsSections,
  type SettingsSectionId,
} from '@/pages/settings/settingsNavigation'

// The Migrate entry asks the server whether a limit has paused it. These tests leave that out
vi.mock('@/api/action-status', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/action-status')>()),
  useActionClosedReason: () => undefined,
}))

function Content() {
  return (
    <>
      <p>Section content</p>
      <button type="button">Open</button>
      <a href="https://example.com/more">More</a>
    </>
  )
}

const added = { title: 'Notes', Content }

describe('the section', () => {
  const markup = renderToStaticMarkup(<AddedSection section={added} />)

  it("has the title the build gave as its heading, with the entry's id for links to land on", () => {
    expect(markup).toContain(`<section id="${ADDED_SETTINGS_SECTION_ID}">`)
    expect(markup).toMatch(/<h2 class="[^"]*">Notes<\/h2>/)
  })

  it('draws the build content, buttons and links included, after the heading and in the tab order', () => {
    expect(markup.indexOf('<h2')).toBeLessThan(markup.indexOf('<button type="button">Open</button>'))
    expect(markup).toContain('<a href="https://example.com/more">More</a>')
    expect(markup).not.toMatch(/tabindex="-1"|inert|aria-hidden/)
  })

  it('adds no wording of its own beside the title and the content', () => {
    const text = markup
      .replace(/<[^>]+>/g, '|')
      .split('|')
      .filter(Boolean)

    expect(text).toEqual(['Notes', 'Section content', 'Open', 'More'])
  })
})

describe('the navigation', () => {
  const sections = buildSettingsSections(added)
  const activeSection: SettingsSectionId = ADDED_SETTINGS_SECTION_ID
  const props = {
    sections,
    activeSection,
    onSectionSelect: () => {},
    onMigrateSelect: () => {},
    exporting: false,
    onExportSelect: () => {},
  }

  it('marks Connections as the shown group in the wide screen group menu', () => {
    const groupMenu = renderToStaticMarkup(<SettingsDesktopGroupTabs {...props} />)

    expect(groupMenu).toMatch(/aria-current="page">(?:(?!<\/button>).)*Connections/s)
  })

  it("lists the section last under Connections in the narrow screen's list", () => {
    const list = renderToStaticMarkup(<SettingsSectionIndex {...props} cameFrom={null} />)
    const connections = /aria-labelledby="settings-index-group-connections">(.*?)<\/div><\/div>/s.exec(list)?.[1] ?? ''

    expect(connections).toContain('Bank connections')
    expect(connections.lastIndexOf('Notes')).toBeGreaterThan(connections.lastIndexOf('Bank connections'))
  })
})
