/**
 * Covers the saved ranges under the Insights range picker while the user may only read their data
 *
 * These tests catch Save or a range's delete button staying live once the server says the data is
 * read-only, and applying a saved range being held back with them. Applying a range only reads
 */
import { describe, expect, it } from 'vitest'
import type { SavedInsightsRange } from '@/api/insights'
import { SavedRanges } from '@/pages/insights/components/SavedRanges'
import {
  buttonTagNamed,
  expectHeldBack,
  expectOpen,
  READ_ONLY_NOTICE,
  renderWithProfile,
} from '@tests/hooks/readOnlyFixtures'

const RANGE: SavedInsightsRange = {
  id: 'range-1',
  name: 'Long look',
  amount: 6,
  unit: 'month',
  qualifier: 'past',
  created_at: '2026-01-01T00:00:00Z',
}

function render(notice: typeof READ_ONLY_NOTICE | null) {
  return renderWithProfile(
    <SavedRanges
      savedRanges={[RANGE]}
      savedRangesError={null}
      savedRangesFailed={false}
      hasMore={false}
      loadingMore={false}
      onLoadMore={() => undefined}
      draftRangeTooLong={false}
      onSaveCurrentRange={async () => undefined}
      onApplySavedRange={() => undefined}
      onDeleteSavedRange={() => undefined}
    />,
    notice,
  )
}

describe('the saved ranges', () => {
  it('holds back Save and the delete button of a range while the user may only read', () => {
    const markup = render(READ_ONLY_NOTICE)

    expectHeldBack(markup, 'Save')
    expectHeldBack(markup, 'Delete Long look')
  })

  it('leaves applying a saved range open while the user may only read', () => {
    const markup = render(READ_ONLY_NOTICE)
    const apply = /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*Long look(?:(?!<\/button>)[\s\S])*<\/button>/.exec(
      markup,
    )?.[0]

    expect(apply).toBeDefined()
    expect(apply).not.toContain('aria-disabled="true"')
  })

  it('leaves Save and delete open for a user who may change data', () => {
    const markup = render(null)

    // Save keeps its own reason while no name is typed, so only the read-only one is checked for it
    expect(buttonTagNamed(markup, 'Save')).not.toBe('')
    expect(markup).not.toContain('Your data is read-only')
    expectOpen(markup, 'Delete Long look')
  })
})
