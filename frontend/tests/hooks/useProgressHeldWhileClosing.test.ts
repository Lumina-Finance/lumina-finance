/**
 * Covers what an export's modal keeps of its progress as the export runs, ends and the modal closes
 *
 * These tests catch a failed export leaving its modal on the progress while the modal stays open, and that
 * progress coming back as the modal closes later
 */
import { describe, expect, it } from 'vitest'
import { nextHeldProgress } from '@/hooks/useProgressHeldWhileClosing'
import type { ExportProgressState } from '@/utils/exportProgress'

const RUNNING: ExportProgressState = { startedAt: 1_000, updatedAt: 2_000, rowsDone: 40, rowsTotal: 100 }

describe('nextHeldProgress', () => {
  it('keeps the latest progress while the export runs', () => {
    expect(nextHeldProgress(RUNNING, true, null)).toBe(RUNNING)
  })

  it('keeps the last progress when the export ends as the modal closes', () => {
    expect(nextHeldProgress(null, false, RUNNING)).toBe(RUNNING)
  })

  it('drops the progress when the export ends and the modal stays open', () => {
    expect(nextHeldProgress(null, true, RUNNING)).toBeNull()
  })

  it('has nothing to show when the modal closes after a failed export went back to its question', () => {
    const afterFailure = nextHeldProgress(null, true, RUNNING)

    expect(nextHeldProgress(null, false, afterFailure)).toBeNull()
  })
})
