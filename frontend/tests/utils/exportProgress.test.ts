/**
 * Covers what an export's progress bar says: the share done, the percentage beside the bar, and the time
 * left worked out from how fast the rows so far arrived
 */
import { describe, expect, it } from 'vitest'
import { describeExportTimeLeft, getExportFraction, getExportPercent } from '@/utils/exportProgress'

const STARTED_AT = 1_000_000

function state(rowsDone: number, rowsTotal: number | null) {
  return { startedAt: STARTED_AT, updatedAt: STARTED_AT, rowsDone, rowsTotal }
}

describe('getExportFraction and getExportPercent', () => {
  it('know nothing before the first part says how large the export is', () => {
    expect(getExportFraction(state(0, null))).toBeNull()
    expect(getExportPercent(state(0, null))).toBeNull()
  })

  it('round the percentage down, so it reads 100% only once every row has arrived', () => {
    expect(getExportPercent(state(999, 1000))).toBe(99)
    expect(getExportPercent(state(1000, 1000))).toBe(100)
  })

  it('count an export of nothing as whole', () => {
    expect(getExportFraction(state(0, 0))).toBe(1)
  })
})

describe('describeExportTimeLeft', () => {
  it('says nothing until a row has arrived to go by', () => {
    expect(describeExportTimeLeft(state(0, null), STARTED_AT + 5_000)).toBeNull()
    expect(describeExportTimeLeft(state(0, 100), STARTED_AT + 5_000)).toBeNull()
  })

  it('says nothing once every row has arrived', () => {
    expect(describeExportTimeLeft(state(100, 100), STARTED_AT + 5_000)).toBeNull()
  })

  it('rounds the time left up to the whole minute', () => {
    // A quarter took 61 seconds, so three quarters take 183 seconds. That rounds up to 4 minutes
    expect(describeExportTimeLeft(state(25, 100), STARTED_AT + 61_000)).toBe('About 4 minutes left')
    // Half took 61 seconds, so 61 seconds are left. That rounds up to 2 minutes
    expect(describeExportTimeLeft(state(50, 100), STARTED_AT + 61_000)).toBe('About 2 minutes left')
  })

  it('names one minute in the singular', () => {
    expect(describeExportTimeLeft(state(50, 100), STARTED_AT + 60_000)).toBe('About 1 minute left')
  })

  it('says less than a minute once under a minute is left', () => {
    expect(describeExportTimeLeft(state(90, 100), STARTED_AT + 60_000)).toBe('Less than a minute left')
  })
})
