/**
 * Covers the import rule row's menu while the user may only read their data
 *
 * These tests catch Delete staying choosable once the server says the data is read-only, Edit and the
 * moves being held back with it (Edit opens the editor read-only, and the moves have their own reasons),
 * and Delete held back for a user who may change their data. The menu's items are read through a stand-in
 * for the menu, since the real one draws its items only once it is open
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Currency } from '@/api/currency'
import type { ImportRule } from '@/api/import-rules'

type Item = { label: string; disabledReason?: string | null }
const menu = vi.hoisted(() => ({ items: [] as Item[] }))
vi.mock('@/components/passkeys/OverflowMenu', () => ({
  OverflowMenu: ({ items }: { items: Item[] }) => {
    menu.items = items
    return null
  },
}))
vi.mock('@/components/loading/PendingLabel', () => ({
  PendingLabel: ({ children }: { children: unknown }) => children,
}))

import { RuleRow } from '@/pages/settings/components/import-rules-section/list/Row'
import { READ_ONLY_NOTICE, withReadOnlyProfile } from '@tests/hooks/readOnlyFixtures'

const CURRENCIES: Currency[] = [{ id: 'CAD', name: 'Canadian dollar', symbol: '$', minor_unit_exponent: 2 }]
const RULE: ImportRule = {
  id: 'rule-1',
  name: 'Market',
  position: 0,
  match: 'all',
  conditions: [{ kind: 'condition', attribute: 'description', operator: 'contains', value: 'GROCER' }],
  merchant: { id: 'm1', name: 'Corner Market' },
  category: { id: 'c1', name: 'Groceries' },
  tags: [{ id: 't1', name: 'food' }],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

function renderMenuItems(notice: typeof READ_ONLY_NOTICE | null): Item[] {
  renderToStaticMarkup(
    withReadOnlyProfile(
      createElement(RuleRow, {
        rule: RULE,
        currencies: CURRENCIES,
        grip: null,
        isLast: false,
        moveUp: { position: 0, reason: null },
        moveDown: { position: 2, reason: null },
        movingReason: null,
        confirmingDelete: false,
        deleting: false,
        onEdit: () => {},
        onMoveUp: () => {},
        onMoveDown: () => {},
        onDeleteRequest: () => {},
        onDeleteCancel: () => {},
        onDeleteConfirm: () => {},
      }),
      notice,
    ),
  )
  return menu.items
}

const reasonOf = (items: Item[], label: string) => items.find((item) => item.label === label)?.disabledReason

describe('the import rule row menu', () => {
  it('holds Delete back with the read-only reason while the user may only read, and leaves Edit and the moves', () => {
    const items = renderMenuItems(READ_ONLY_NOTICE)

    expect(reasonOf(items, 'Delete')).toBe('Your data is read-only')
    expect(reasonOf(items, 'Edit')).toBeFalsy()
    expect(reasonOf(items, 'Move up')).toBeFalsy()
  })

  it('leaves Delete choosable for a user who may change data', () => {
    expect(reasonOf(renderMenuItems(null), 'Delete')).toBeFalsy()
  })
})
