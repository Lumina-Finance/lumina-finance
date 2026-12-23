/**
 * Covers the icon on the transaction list toolbar's main button
 *
 * The button adds a transaction on most pages and updates a value on a property or vehicle account's page.
 * These tests catch the given icon being dropped at either width, or in the hidden copy that measures the
 * desktop button, and catch Add transaction losing its plus
 */
import { createElement } from 'react'
import { PencilLine, type LucideIcon } from 'lucide-react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const screen = vi.hoisted(() => ({ isDesktop: true }))

// The crossfade needs a browser to mount, so a button's content is drawn without its animated layers
vi.mock('@/components/loading/Crossfade', () => ({ Crossfade: ({ children }: { children: unknown }) => children }))
vi.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => screen.isDesktop }))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', tz: 'America/Toronto', base_currency: 'CAD' }, accessToken: 'token' }),
}))

import TransactionListToolbar from '@/components/transactions/toolbar/ListToolbar'
import { renderWithProfile } from '@tests/hooks/readOnlyFixtures'

const noop = () => {}

/** Draws the toolbar with nothing selected, so its main button holds the only plus or pencil */
function render(main: { createLabel?: string; CreateIcon?: LucideIcon } = {}) {
  return renderWithProfile(
    createElement(TransactionListToolbar, {
      search: '',
      onSearchChange: noop,
      onSearchSubmit: noop,
      filters: {},
      setFilter: noop,
      categories: [],
      accounts: [],
      showAccountFilter: true,
      onCreateTransaction: noop,
      ...main,
    }),
  )
}

function countIcon(markup: string, name: string): number {
  return markup.match(new RegExp(`<svg[^>]*\\blucide-${name}[ "]`, 'g'))?.length ?? 0
}

beforeEach(() => {
  screen.isDesktop = true
})

describe.each([true, false])("the main button's icon, with a desktop width of %s", (isDesktop) => {
  it('is a plus where the button adds a transaction', () => {
    screen.isDesktop = isDesktop
    const markup = render()

    expect(countIcon(markup, 'plus')).toBeGreaterThan(0)
    expect(countIcon(markup, 'pencil-line')).toBe(0)
  })

  it('is the given icon in every copy of the button, with no plus left', () => {
    screen.isDesktop = isDesktop
    const pluses = countIcon(render(), 'plus')
    const markup = render({ createLabel: 'Update value', CreateIcon: PencilLine })

    expect(countIcon(markup, 'pencil-line')).toBe(pluses)
    expect(countIcon(markup, 'plus')).toBe(0)
  })
})
