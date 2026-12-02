/**
 * Covers the runway threshold slider while the user may only read their data
 *
 * These tests catch a handle that can still be dragged or moved by key once the server says the data is
 * read-only, a legend input left open beside held handles, and a slider held back for a user who may
 * change their data
 */
import { describe, expect, it } from 'vitest'
import { RunwayThresholdSlider } from '@/pages/settings/components/runway-section/ThresholdSlider'
import { expectHeldBack, expectOpen, READ_ONLY_NOTICE, renderWithProfile } from '@tests/hooks/readOnlyFixtures'

const THRESHOLDS = { riskyBelowMonths: 3, healthyAtMonths: 6 }

function render(notice: typeof READ_ONLY_NOTICE | null) {
  return renderWithProfile(<RunwayThresholdSlider thresholds={THRESHOLDS} onThresholdChange={() => {}} />, notice)
}

describe('the runway threshold slider', () => {
  it('holds back both handles and disables the legend inputs while the user may only read', () => {
    const markup = render(READ_ONLY_NOTICE)

    expectHeldBack(markup, 'Risky threshold')
    expectHeldBack(markup, 'Healthy threshold')
    expect(/<fieldset\b[^>]*>/.exec(markup)?.[0]).toContain('disabled=""')
  })

  it('leaves the handles and the legend inputs open for a user who may change data', () => {
    const markup = render(null)

    expectOpen(markup, 'Risky threshold')
    expectOpen(markup, 'Healthy threshold')
    expect(/<fieldset\b[^>]*>/.exec(markup)?.[0]).not.toContain('disabled')
    expect(markup).not.toContain('Your data is read-only')
  })
})
