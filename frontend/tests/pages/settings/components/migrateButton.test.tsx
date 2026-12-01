/**
 * Tests the settings entry to the migrate page: it is a plain menu item until a limit has paused
 * migrating, then it is greyed but still reachable and says why in the server's own sentence. A pause
 * on the other kind of import never greys it
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ActionName } from '@/api/action-status'
import { actionStatusKeys } from '@/api/cache/queryKeys'
import MigrateButton from '@/pages/settings/components/MigrateButton'
import { SettingsDesktopSectionSidebar, SettingsMobileSectionMenu } from '@/pages/settings/components/SectionNavigation'
import { buildSettingsSections } from '@/pages/settings/settingsNavigation'

// The status read only needs the sign-in's token to send a request, and none is sent while rendering
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ accessToken: 'token' }) }))

const PAUSED_BY_A_LIMIT = 'Migrating is paused for this account'

function render(closed?: ActionName) {
  const client = new QueryClient()
  if (closed) {
    client.setQueryData(actionStatusKeys.action(closed), {
      actions: { [closed]: { open: false, reason: PAUSED_BY_A_LIMIT, reopens_at: null } },
    })
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MigrateButton onMigrate={() => {}}>Migrate</MigrateButton>
    </QueryClientProvider>,
  )
}

describe('the settings Migrate entry', () => {
  it('is a plain menu item while nothing has paused it', () => {
    const markup = render()

    expect(markup).toContain('Migrate')
    expect(markup).not.toContain('aria-disabled')
  })

  it("is greyed but focusable with the server's sentence while migrating is paused", () => {
    const markup = render('import_migration')

    expect(markup).toContain('aria-disabled="true"')
    expect(markup).not.toContain(' disabled')
    expect(markup).toContain(PAUSED_BY_A_LIMIT)
  })

  it('stays a plain menu item while only the bank-file import is paused', () => {
    expect(render('import_bank_file')).not.toContain('aria-disabled')
  })
})

describe('each menu that lists the Migrate entry', () => {
  const sections = buildSettingsSections(null)
  const props = {
    sections,
    activeSection: sections[0].id,
    onMigrateSelect: () => {},
    exporting: false,
    onExportSelect: () => {},
    onSectionSelect: () => {},
  }

  /** A menu's markup, and the Migrate button's own tag in it. The tooltip's sentence sits beside the button, not in it */
  function renderMenu(menu: ReactElement, closed: boolean) {
    const client = new QueryClient()
    if (closed) {
      client.setQueryData(actionStatusKeys.action('import_migration'), {
        actions: { import_migration: { open: false, reason: PAUSED_BY_A_LIMIT, reopens_at: null } },
      })
    }
    const markup = renderToStaticMarkup(<QueryClientProvider client={client}>{menu}</QueryClientProvider>)
    return { markup, tag: /<button[^>]*>(?:(?!<\/button>).)*Migrate(?:<\/[a-z]+>)*<\/button>/s.exec(markup)?.[0] ?? '' }
  }

  const sidebar = <SettingsDesktopSectionSidebar {...props} />
  const compactMenu = (
    <SettingsMobileSectionMenu
      {...props}
      activeSettingsSection={sections[0]}
      menuOpen
      menuStuck={false}
      sentinelRef={{ current: null }}
      menuRef={{ current: null }}
      onMenuToggle={() => {}}
    />
  )

  it.each([
    ['the desktop sidebar', sidebar],
    ['the compact menu', compactMenu],
  ])('greys the entry in %s while migrating is paused, and leaves it plain otherwise', (_name, menu) => {
    const paused = renderMenu(menu, true)
    expect(paused.tag).toContain('aria-disabled="true"')
    expect(paused.markup).toContain(PAUSED_BY_A_LIMIT)
    expect(renderMenu(menu, false).tag).not.toContain('aria-disabled')
  })
})
