/**
 * Covers how the section a build adds to Settings is reached and drawn
 *
 * These tests catch the entry missing from the desktop sidebar or the compact menu, the section drawn
 * without its title as its heading, its controls missing from the page or put out of the tab order, and
 * the app adding wording of its own around what the build supplies
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { vi } from 'vitest'
import { AddedSection } from '@/pages/settings/components/AddedSection'
import { SettingsDesktopSectionSidebar, SettingsMobileSectionMenu } from '@/pages/settings/components/SectionNavigation'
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
    expect(markup).toContain('<h2 class="app-section-title">Notes</h2>')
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
    onMigrateSelect: () => {},
    exporting: false,
    onExportSelect: () => {},
    onSectionSelect: () => {},
  }
  const entry = '<button type="button" class="app-nav-link app-nav-link-active" aria-current="true">'

  it('lists the section as a button in the sidebar, last among the sections', () => {
    const sidebar = renderToStaticMarkup(<SettingsDesktopSectionSidebar {...props} />)
    const nav = /<nav [^>]*aria-label="Settings sections">(.*?)<\/nav>/s.exec(sidebar)?.[1] ?? ''

    expect(nav.lastIndexOf(entry)).toBeGreaterThan(-1)
    expect(nav.endsWith('Notes</span></button>')).toBe(true)
  })

  it('lists the section in the compact menu and names it when it is the active one', () => {
    const menu = renderToStaticMarkup(
      <SettingsMobileSectionMenu
        {...props}
        activeSettingsSection={sections.at(-1)!}
        menuOpen
        menuStuck={false}
        sentinelRef={{ current: null }}
        menuRef={{ current: null }}
        onMenuToggle={() => {}}
      />,
    )

    expect(menu).toContain('<span class="min-w-0 truncate">Notes</span>')
    expect(menu).toContain(entry)
  })
})
