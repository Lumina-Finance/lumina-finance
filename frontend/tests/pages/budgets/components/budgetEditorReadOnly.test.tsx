/**
 * Covers the budget editor, shared footer and edit dialogue, while the user may only read their data
 *
 * These tests catch Save changes or Create staying live once the server says the data is read-only, the
 * edit dialogue's fields and archive switch left open, a missing Read-only pill, and the footer or the
 * dialogue held back for a user who may change their data. The footer is shared by creating and editing,
 * so it has its own cases
 */
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { BaseBudget } from '@/api/budgets'

// The date field's calendar draws into a portal on the page body, and markup rendered to a string has neither
vi.mock('react-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-dom')>()),
  createPortal: (children: ReactNode) => children,
}))
vi.stubGlobal('document', { body: {} })
// The amount field measures its currency symbol in the page, and this render has no page to measure in
vi.mock('@/utils/formatCurrency', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/formatCurrency')>()),
  getSymbolInputStyle: () => ({}),
}))

// The crossfade needs a browser to mount, so a button's content is drawn without its animated layers
vi.mock('@/components/loading/Crossfade', () => ({ Crossfade: ({ children }: { children: unknown }) => children }))
vi.mock('@/components/modal/Shell', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/modal/Shell')>()),
  ModalShell: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div>{children}</div> : null),
}))

import BudgetEditModal from '@/pages/budgets/components/budget-editor-modal/EditModal'
import BudgetEditorModalFooter from '@/pages/budgets/components/budget-editor-modal/layout/Footer'
import { READ_ONLY_NOTICE, renderWithProfile } from '@tests/hooks/readOnlyFixtures'

const BUDGET: BaseBudget = {
  id: 'b1',
  owner_id: 'u1',
  group_id: null,
  name: 'Food',
  currency: 'CAD',
  recurrence_freq: 'MONTHLY',
  instance_length: 1,
  recurrence_weekday: null,
  recurrence_dom: null,
  recurrence_month: null,
  recurs: true,
  created_at: '2026-01-01T00:00:00Z',
  is_archived: false,
  category_ids: [],
}

const submitTag = (markup: string) => /<button\b[^>]*data-testid="budget-submit"[^>]*>/.exec(markup)?.[0] ?? ''

function renderFooter(notice: typeof READ_ONLY_NOTICE | null) {
  return renderWithProfile(
    <BudgetEditorModalFooter
      level="page"
      isPending={false}
      submitDisabled={false}
      submitLabel="Save changes"
      onClose={() => {}}
    />,
    notice,
  )
}

function renderEditor(notice: typeof READ_ONLY_NOTICE | null) {
  return renderWithProfile(
    <BudgetEditModal
      open
      baseBudget={BUDGET}
      latestPeriod={undefined}
      categories={[]}
      currencies={[{ id: 'CAD', name: 'Canadian Dollar', symbol: '$', minor_unit_exponent: 2 }]}
      today="2026-10-05"
      onClose={() => {}}
      onSaved={() => {}}
    />,
    notice,
  ).replaceAll('<!-- -->', '')
}

describe('the budget editor footer', () => {
  it('holds the submit back with the reason while the user may only read, still focusable', () => {
    const tag = submitTag(renderFooter(READ_ONLY_NOTICE))

    expect(tag).toContain('aria-disabled="true"')
    expect(tag).not.toMatch(/\sdisabled=""/)
    expect(tag).toContain('aria-describedby=')
  })

  it('leaves the submit open for a user who may change data', () => {
    expect(submitTag(renderFooter(null))).not.toContain('aria-disabled="true"')
  })
})

describe('the edit budget dialogue', () => {
  it('shows the Read-only pill, holds Save changes back, and disables the archive section while the user may only read', () => {
    const markup = renderEditor(READ_ONLY_NOTICE)

    expect(markup).toContain('data-testid="read-only-reason-pill"')
    expect(submitTag(markup)).toContain('aria-disabled="true"')
    expect(markup).toMatch(/<fieldset\b[^>]*disabled=""[^>]*>/)
    expect(markup).toContain('Your data is read-only')
  })

  it('shows no pill and leaves Save changes without the read-only reason for a user who may change data', () => {
    const markup = renderEditor(null)

    expect(markup).not.toContain('read-only-reason-pill')
    expect(markup).not.toContain('Your data is read-only')
    expect(markup).not.toMatch(/<fieldset\b[^>]*disabled=""[^>]*>/)
  })
})
