/**
 * Tests the Leave for review answer a person who applies their import rules themselves can give a
 * category value. Its rows go to review without a category
 *
 * These tests catch the answer being dropped as a category that no longer exists, being sent as a
 * category id, or being given a type to edit
 */
import { describe, expect, it } from 'vitest'
import type { Category } from '@/api/categories'
import { CREATE_CATEGORY_VALUE, LEAVE_FOR_REVIEW_VALUE } from '@/pages/imports/constants'
import {
  addLeaveForReviewOption,
  buildImportCategoryMapping,
  buildImportCategoryMatchOptions,
  dropVanishedCategoryMappings,
  getCategoryMatchKind,
  isExistingCategoryMatch,
} from '@/pages/imports/utils'

const GROCERIES: Category = {
  id: 'groceries',
  group_id: null,
  owner_id: 'user-1',
  name: 'Groceries',
  kind: 'expense',
  icon: null,
  is_system: false,
  created_at: '2026-01-01T00:00:00Z',
}

describe('the Leave for review answer', () => {
  it('is offered second, after Create new category, beside the rest of the import actions', () => {
    const options = addLeaveForReviewOption(buildImportCategoryMatchOptions([GROCERIES]))

    expect(options.map((option) => option.value)).toEqual([CREATE_CATEGORY_VALUE, LEAVE_FOR_REVIEW_VALUE, 'groceries'])
    expect(options[1]).toMatchObject({ label: 'Leave for review', group: 'Import action' })
  })

  it('is sent as leave_for_review with no category and no type', () => {
    const errors: string[] = []

    const built = buildImportCategoryMapping(
      {
        source: '(withdrawal, no category)',
        label: '(withdrawal, no category)',
        createName: '',
        choice: LEAVE_FOR_REVIEW_VALUE,
        createKind: undefined,
        rename: undefined,
        categoryById: new Map([[GROCERIES.id, GROCERIES]]),
        createdByKey: new Map(),
        refusesGroupCategory: false,
      },
      (message) => errors.push(message),
    )

    expect(errors).toEqual([])
    expect(built?.mapping).toEqual({ source: '(withdrawal, no category)', leave_for_review: true })
    expect(built?.kind).toBeNull()
  })

  it('is not an existing category, and has no type however the file reads its amounts', () => {
    expect(isExistingCategoryMatch(LEAVE_FOR_REVIEW_VALUE)).toBe(false)
    expect(getCategoryMatchKind(LEAVE_FOR_REVIEW_VALUE, 'expense', 'Expense', new Map())).toBe('')
  })

  it('is kept when the categories load, where an id that no category holds is cleared', () => {
    const { mappings, clearedSources } = dropVanishedCategoryMappings(
      { left: LEAVE_FOR_REVIEW_VALUE, gone: 'deleted', kept: 'groceries' },
      new Map([[GROCERIES.id, GROCERIES]]),
    )

    expect(mappings).toEqual({ left: LEAVE_FOR_REVIEW_VALUE, kept: 'groceries' })
    expect([...clearedSources]).toEqual(['gone'])
  })
})
