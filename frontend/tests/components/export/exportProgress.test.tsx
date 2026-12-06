/**
 * Covers the words an export's progress shows at each stage: preparing before the first part, rows and the
 * time left while parts arrive, and saving once every row is in, with the note asking to keep the page open
 *
 * These tests catch a stage showing another stage's words, or the progress losing its note
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExportProgressBody } from '@/components/export/ExportProgressModal'
import type { ExportProgressState } from '@/utils/exportProgress'

const NOW = Date.UTC(2026, 11, 2, 12, 0)
const MINUTE_MS = 60_000

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

/** The markup of the progress at one stage, started the given minutes ago */
function render(state: Omit<ExportProgressState, 'startedAt' | 'updatedAt'>, startedMinutesAgo = 0) {
  return renderToStaticMarkup(
    <ExportProgressBody progress={{ ...state, startedAt: NOW - startedMinutesAgo * MINUTE_MS, updatedAt: NOW }} />,
  )
}

describe('the progress of an export', () => {
  it('says it is preparing the export before the first part says how large it is', () => {
    const markup = render({ rowsDone: 0, rowsTotal: null })

    expect(markup).toContain('Preparing your export')
    expect(markup).toContain('Working out the time left')
    expect(markup).not.toContain(' rows')
  })

  it('says it is working out the time left once the size is known and no row has arrived', () => {
    const markup = render({ rowsDone: 0, rowsTotal: 100 })

    expect(markup).toContain('0 of 100 rows')
    expect(markup).toContain('Working out the time left')
  })

  it('shows the rows so far, the percentage and the whole minutes left while parts arrive', () => {
    const markup = render({ rowsDone: 1_250, rowsTotal: 5_000 }, 2)

    expect(markup).toContain('1,250 of 5,000 rows')
    expect(markup).toContain('25%')
    expect(markup).toContain('About 6 minutes left')
    expect(markup).not.toContain('Preparing your export')
  })

  it('says it is saving the file once every row has arrived', () => {
    const markup = render({ rowsDone: 5_000, rowsTotal: 5_000 }, 8)

    expect(markup).toContain('100%')
    expect(markup).toContain('Saving your file')
    expect(markup).not.toMatch(/time left|minutes? left/)
  })

  it('asks to keep the page open at every stage', () => {
    for (const state of [
      { rowsDone: 0, rowsTotal: null },
      { rowsDone: 10, rowsTotal: 100 },
      { rowsDone: 100, rowsTotal: 100 },
    ]) {
      expect(render(state)).toContain('Please keep this page open until the file saves.')
    }
  })
})
