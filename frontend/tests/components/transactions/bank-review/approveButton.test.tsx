/**
 * Covers the button above the waiting items: Approve all, and Approve selected while an item is ticked
 *
 * These tests catch the button staying live when no waiting item holds a merchant and a category,
 * giving the old reasons, hiding the reason from a screen reader, a button that can be pressed again
 * while its press is running, one that stays live or shows a reason while Reapply updated rules runs, and
 * one that keeps saying Approve all, or judges every waiting item, once some are ticked. The width it
 * keeps while the spinner shows, and the change of its label, are measured in the browser
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// The crossfade needs a browser to mount, so the button's content is drawn without its animated layers
vi.mock('@/components/loading/Crossfade', () => ({ Crossfade: ({ children }: { children: unknown }) => children }))

import type { ReadOnlyNotice } from '@/api/user/types'
import { ApproveButton } from '@/components/transactions/bank-review/ApproveButton'
import type { TickedReviewItem } from '@/components/transactions/utils/bankReview'
import { READ_ONLY_NOTICE, withReadOnlyProfile } from '@tests/hooks/readOnlyFixtures'
import { createReviewItem, joinLabels } from './fixtures'

const RULE = { id: 'rule-1', name: 'Cafes' }
const READY: TickedReviewItem = {
  ...createReviewItem('ready', 'new', 'everyday', {
    rule_fill: {
      merchant: { id: 'm', name: 'Corner Cafe', rule: RULE, auto_matched: false },
      category: { id: 'c', name: 'Coffee shops', kind: 'expense', rule: RULE, auto_matched: false },
      tags: [],
      category_left_out: null,
      tags_left_out: null,
    },
  }),
  hasChanged: false,
  isArchived: false,
}
const UNFILLED: TickedReviewItem = {
  ...createReviewItem('unfilled', 'new', 'everyday'),
  hasChanged: false,
  isArchived: false,
}

function render(
  anyAddable: boolean,
  state: { approving?: 'all' | 'selected'; isHeldOff?: boolean; tickedItems?: TickedReviewItem[] } = {},
  notice: ReadOnlyNotice | null = null,
): string {
  return joinLabels(
    renderToStaticMarkup(
      withReadOnlyProfile(
        createElement(ApproveButton, {
          rules: { any_addable: anyAddable, read_only_reason: null },
          tickedItems: [],
          approving: null,
          isHeldOff: false,
          onApprove: () => {},
          ...state,
        }),
        notice,
      ),
    ),
  )
}

describe('the Approve all button', () => {
  it('is held off with the read-only reason, though a waiting item could be approved, while the user may only read', () => {
    const markup = render(true, {}, READ_ONLY_NOTICE)

    expect(markup).toContain('aria-disabled="true"')
    expect(markup).toContain('Your data is read-only')
  })

  it('is live when a waiting item holds a merchant and a category', () => {
    const markup = render(true)

    expect(markup).toContain('>Approve all<')
    expect(markup).not.toContain('aria-disabled')
  })

  it('is greyed with its one reason, still focusable, when no waiting item has both', () => {
    const markup = render(false)

    expect(markup).toContain('aria-disabled="true"')
    expect(markup).not.toMatch(/<button[^>]* disabled=""/)
    expect(markup).toContain('No waiting item is ready to add: each needs a merchant and a category')
    expect(markup).toContain('>Approve all<')
  })

  it('is held off and marked busy while its press runs, with no reason', () => {
    const markup = render(true, { approving: 'all' })

    expect(markup).toMatch(/<button[^>]* disabled=""/)
    expect(markup).toContain('aria-busy="true"')
    expect(markup).not.toContain('No waiting item')
  })

  it('is held off with no reason and not busy while Reapply updated rules runs, even with nothing to add', () => {
    for (const anyAddable of [true, false]) {
      const markup = render(anyAddable, { isHeldOff: true })

      expect(markup).toMatch(/<button[^>]* disabled=""/)
      expect(markup).toContain('aria-busy="false"')
      expect(markup).not.toContain('No waiting item')
    }
  })
})

describe('the button while items are ticked', () => {
  it('says Approve selected and is live when a ticked item is ready', () => {
    const markup = render(true, { tickedItems: [UNFILLED, READY] })

    expect(markup).toContain('>Approve selected<')
    expect(markup).not.toContain('Approve all')
    expect(markup).not.toContain('aria-disabled')
  })

  it('counts only the ready items in its hint, since a press leaves the rest waiting', () => {
    expect(render(true, { tickedItems: [UNFILLED, READY] })).toContain('Adds 1 of 2 ticked items to your ledger')
    expect(render(true, { tickedItems: [READY] })).toContain('Adds 1 ticked item to your ledger')
  })

  it('keeps the name of the press that runs when the ticks change meanwhile', () => {
    expect(render(true, { approving: 'all', tickedItems: [READY] })).not.toContain('Approve selected')
    expect(render(true, { approving: 'selected', tickedItems: [] })).not.toContain('Approve all')
  })

  it('is greyed when no ticked item is ready, though an unticked one is', () => {
    const markup = render(true, { tickedItems: [UNFILLED] })

    expect(markup).toContain('>Approve selected<')
    expect(markup).toContain('aria-disabled="true"')
    expect(markup).toContain('No ticked item is ready to add: each needs a merchant and a category')
  })
})
