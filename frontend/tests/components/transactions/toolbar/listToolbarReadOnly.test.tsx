/**
 * Covers the transaction list toolbar's controls that change data while the user may only read it
 *
 * These tests catch Import, Edit, Delete, Dismiss or Add transaction staying live once the server says the
 * data is read-only, and any of them held back for a user who may change their data. Searching, filtering
 * and exporting only read, so they are left alone
 */
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

// The crossfade needs a browser to mount, so a button's content is drawn without its animated layers
vi.mock('@/components/loading/Crossfade', () => ({ Crossfade: ({ children }: { children: unknown }) => children }))
vi.mock('@/hooks/useMediaQuery', () => ({ useMediaQuery: () => true }))
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 'user-1', tz: 'America/Toronto', base_currency: 'CAD' }, accessToken: 'token' }),
}))

import TransactionListToolbar from '@/components/transactions/toolbar/ListToolbar'
import { buttonTagsNamed, READ_ONLY_NOTICE, renderWithProfile } from '@tests/hooks/readOnlyFixtures'

const noop = () => {}

function render(notice: typeof READ_ONLY_NOTICE | null) {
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
      onImport: noop,
      onExport: noop,
      isSelecting: true,
      selectedCount: 1,
      onEditSelection: noop,
      onDeleteSelection: noop,
      onDismissSelection: noop,
      onToggleSelecting: noop,
    }),
    notice,
  )
}

const CONTROLS = [
  'Import transactions',
  'Edit the selected transactions',
  'Delete the selected transactions',
  'Dismiss the selected items',
  'Add transaction',
]

describe('the transaction list toolbar', () => {
  it.each(CONTROLS)(
    'holds %s back with the read-only reason, at every width it is drawn, while the user may only read',
    (name) => {
      const markup = render(READ_ONLY_NOTICE)
      const tags = buttonTagsNamed(markup, name)

      expect(tags.length, `${name} is drawn`).toBeGreaterThan(0)
      for (const tag of tags) {
        expect(tag).toMatch(/aria-disabled="true"|\sdisabled=""/)
        expect(tag).toContain('aria-describedby=')
      }
      expect(markup).toContain('Your data is read-only')
    },
  )

  it.each(CONTROLS)('leaves %s open for a user who may change data', (name) => {
    const markup = render(null)
    const tags = buttonTagsNamed(markup, name)

    expect(tags.length, `${name} is drawn`).toBeGreaterThan(0)
    for (const tag of tags) expect(tag).not.toContain('aria-disabled="true"')
    expect(markup).not.toContain('Your data is read-only')
  })
})
