/**
 * Covers the Edit and Delete buttons on the category, merchant and tag rows in Settings while the user may
 * only read their data
 *
 * These tests catch a row that keeps either button live once the server says the data is read-only, a
 * button held back without a reason a screen reader can reach, and a row held back for a user who may
 * still change their data. Each row kind is a different component, so each has its own case
 */
import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import type { Category } from '@/api/categories'
import type { Merchant } from '@/api/merchants'
import type { Tag } from '@/api/tags'
import CategorySettingsRow from '@/pages/settings/components/category-settings-section/list/Row'
import MerchantMobileRow from '@/pages/settings/components/merchant-settings-section/list/MobileRow'
import MerchantRow from '@/pages/settings/components/merchant-settings-section/list/Row'
import TagRow from '@/pages/settings/components/tag-settings-section/list/Row'
import { expectHeldBack, expectOpen, READ_ONLY_NOTICE, renderWithProfile } from '@tests/hooks/readOnlyFixtures'

const CATEGORY: Category = {
  id: 'c1',
  group_id: null,
  owner_id: 'u1',
  name: 'Groceries',
  kind: 'expense',
  icon: null,
  is_system: false,
  created_at: '2026-01-01T00:00:00Z',
}
const MERCHANT: Merchant = {
  id: 'm1',
  owner_id: 'u1',
  group_id: null,
  name: 'Corner Shop',
  is_system: false,
  default_category_id: null,
  created_at: '2026-01-01T00:00:00Z',
}
const TAG: Tag = { id: 't1', owner_id: 'u1', group_id: null, name: 'weekly', created_at: '2026-01-01T00:00:00Z' }

const noop = () => {}
const common = {
  confirmingDelete: false,
  deleting: false,
  isEditing: false,
  isLast: false,
  onDeleteCancel: noop,
  onDeleteConfirm: noop,
  onDeleteRequest: noop,
  onEdit: noop,
  onEditCancel: noop,
}

const rows: [string, (notice: typeof READ_ONLY_NOTICE | null) => string, string][] = [
  [
    'category',
    (notice) => renderWithProfile(createElement(CategorySettingsRow, { ...common, category: CATEGORY }), notice),
    'Groceries',
  ],
  [
    'merchant',
    (notice) =>
      renderWithProfile(
        createElement(MerchantRow, {
          ...common,
          merchant: MERCHANT,
          categoryById: new Map(),
          categoryOptions: [],
          defaultCategoryLabelledBy: 'label',
          shouldReduceMotion: true,
        }),
        notice,
      ),
    'Corner Shop',
  ],
  [
    'merchant on a phone',
    (notice) =>
      renderWithProfile(
        createElement(MerchantMobileRow, {
          ...common,
          merchant: MERCHANT,
          categoryById: new Map(),
          categoryOptions: [],
          shouldReduceMotion: true,
        }),
        notice,
      ),
    'Corner Shop',
  ],
  [
    'tag',
    (notice) => renderWithProfile(createElement(TagRow, { ...common, tag: TAG, shouldReduceMotion: true }), notice),
    'weekly',
  ],
]

describe('the settings list rows', () => {
  it.each(rows)('holds back Edit and Delete on a %s row while the user may only read', (_kind, render, name) => {
    const markup = render(READ_ONLY_NOTICE)

    expectHeldBack(markup, `Edit ${name}`)
    expectHeldBack(markup, `Delete ${name}`)
  })

  it.each(rows)('leaves Edit and Delete open on a %s row for a user who may change data', (_kind, render, name) => {
    const markup = render(null)

    expectOpen(markup, `Edit ${name}`)
    expectOpen(markup, `Delete ${name}`)
    expect(markup).not.toContain('Your data is read-only')
  })
})
