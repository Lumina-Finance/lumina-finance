/**
 * Guards the spending comparison header's one FX badge. A gap in the earlier periods behind the average, a missing
 * rate or amounts left out because converting them is refused, joins the card's own badge rather than adding a second
 * badge beside it, and stays out of the badge while the card compares with the previous period
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { FxStatus } from '@/api/shared/fx'
import { SpendingComparisonHeader } from '@/pages/dashboard/widgets/spending-comparison/Header'

const REASON = 'This server allows no more of these'
const CARD_MESSAGE = 'Spending in this comparison was already in your base currency'
const AVERAGE_GAP_MESSAGE = 'Some foreign currency spending in the earlier periods could not be converted'
const AVERAGE_MISSING_RATE: FxStatus = { state: 'incomplete', missing_pairs: [{ base: 'USD', quote: 'CAD' }] }

function render(averageFxStatus: FxStatus | undefined, showAverage = true) {
  return renderToStaticMarkup(
    <SpendingComparisonHeader
      spendingRange="MTD"
      fxStatus={{ state: 'none', missing_pairs: [] }}
      averageFxStatus={averageFxStatus}
      showAverage={showAverage}
      onRangeChange={() => undefined}
    />,
  )
}

function countFxBadges(markup: string) {
  return markup.match(/aria-label="[^"]*FX status"/g)?.length ?? 0
}

describe('spending comparison header FX badge', () => {
  it("folds an average's missing rate into the card's one badge, after the card's own sentence", () => {
    const markup = render(AVERAGE_MISSING_RATE)
    expect(countFxBadges(markup)).toBe(1)
    expect(markup).toContain('aria-label="Spending comparison FX status"')
    expect(markup).toContain(`${CARD_MESSAGE}. ${AVERAGE_GAP_MESSAGE}`)
    expect(markup).toContain('USD/CAD')
    expect(markup).toContain('data-fx-tone="red"')
  })

  it("gives the reason amounts behind the average were left out in the card's one badge", () => {
    const markup = render({ state: 'none', missing_pairs: [], withheld_reason: REASON })
    expect(countFxBadges(markup)).toBe(1)
    expect(markup).toContain(REASON)
    expect(markup).toContain('data-fx-tone="gray"')
  })

  it("keeps the card's own sentence alone for an average with no gap or while the previous period shows", () => {
    for (const markup of [
      render({ state: 'none', missing_pairs: [] }),
      render(undefined),
      render(AVERAGE_MISSING_RATE, false),
    ]) {
      expect(countFxBadges(markup)).toBe(1)
      expect(markup).toContain(CARD_MESSAGE)
      expect(markup).not.toContain(AVERAGE_GAP_MESSAGE)
      expect(markup).not.toContain('USD/CAD')
      expect(markup).toContain('data-fx-tone="gray"')
    }
  })
})
