/**
 * Guards the Tracked categories picker holding off the rows not yet chosen once a budget tracks the most
 * it can, instead of letting a 101st pick through to a red error. A held-off row must stay focusable and
 * marked unavailable, so the reason reaches the pointer, the keyboard and a screen reader, and the rows
 * already chosen must stay free to untick
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Category } from '@/api/categories'
import BudgetEditorModalCategorySection from '@/pages/budgets/components/budget-editor-modal/sections/CategorySection'
import type { BudgetFormState } from '@/pages/budgets/types'

const REASON = 'A budget can track up to 100 categories. Please untick one to pick another.'

const categories: Category[] = Array.from({ length: 101 }, (_, index) => ({
  id: `category-${index}`,
  group_id: null,
  owner_id: null,
  name: `Category ${index}`,
  kind: 'expense',
  icon: null,
  is_system: false,
  created_at: '2026-01-01T00:00:00Z',
}))

const IDS = {
  name: 'name',
  currency: 'currency',
  limit: 'limit',
  interval: 'interval',
  recurrenceType: 'recurrence-type',
  frequency: 'frequency',
  periodStart: 'period-start',
  categorySearch: 'category-search',
}

/** Draws the picker with the first `chosen` categories chosen, and returns each row's opening tag by name */
function rowTags(chosen: number, fieldsLocked = false) {
  const form: BudgetFormState = {
    name: 'Groceries',
    currency: 'CAD',
    categoryIds: categories.slice(0, chosen).map((category) => category.id),
    limit: '500',
    recurrenceFreq: 'monthly',
    instanceLength: '1',
    periodStart: '2026-06-01',
    recurs: true,
  }
  const markup = renderToStaticMarkup(
    <BudgetEditorModalCategorySection
      state={{ form, categorySearch: '' }}
      options={{ categories, filteredCategories: categories, currencies: [] }}
      ids={IDS}
      emptyMessage="No categories"
      animateOptions={false}
      fieldsLocked={fieldsLocked}
      showError={() => undefined}
      handlers={{
        onClose: () => undefined,
        onSubmit: () => undefined,
        setField: () => undefined,
        onRecursChange: () => undefined,
        onCategorySearchChange: () => undefined,
        onCategoryToggle: () => undefined,
        onBlur: () => undefined,
      }}
    />,
  )
  const tags = new Map<string, string>()
  for (const match of markup.matchAll(
    /<button([^>]*)>(?:(?!<\/button>).)*?<span class="truncate[^"]*">([^<]*)<\/span><\/button>/g,
  )) {
    tags.set(match[2], match[1])
  }
  return { tags, markup }
}

describe('Tracked categories at the most a budget tracks', () => {
  it('holds the rows not yet chosen off with the reason once 100 are chosen', () => {
    const { tags, markup } = rowTags(100)

    expect(tags.get('Category 100')).toContain('aria-disabled="true"')
    expect(tags.get('Category 100')).not.toMatch(/\sdisabled=""/)
    expect(markup).toContain(REASON)
  })

  it('leaves the rows already chosen free to untick', () => {
    const { tags } = rowTags(100)

    expect(tags.get('Category 0')).not.toContain('aria-disabled')
    expect(tags.get('Category 99')).not.toContain('aria-disabled')
  })

  it('holds nothing off, and shows no reason, below 100', () => {
    const { tags, markup } = rowTags(99)

    expect(tags.get('Category 100')).not.toContain('aria-disabled')
    expect(markup).not.toContain(REASON)
  })

  it('disables the rows outright on an archived budget, with no reason of its own', () => {
    const { tags, markup } = rowTags(100, true)

    expect(tags.get('Category 100')).toMatch(/\sdisabled=""/)
    expect(markup).not.toContain(REASON)
  })
})
