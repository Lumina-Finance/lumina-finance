/**
 * Guards the daily sync time setting against showing a saved time as another, such as midnight as
 * 12 PM, and against sending the server a time other than the one the three lists show
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  joinSyncTime,
  splitSyncTime,
  SYNC_TIME_HOURS,
  SYNC_TIME_MINUTES,
  SYNC_TIME_PERIODS,
} from '@/pages/settings/components/bank-connections-section/syncTime'

describe('splitSyncTime', () => {
  it('shows midnight, noon, the default and a half hour as a 12-hour clock reads them', () => {
    expect(splitSyncTime('00:00:00')).toEqual({ hour: '12', minute: '00', period: 'AM' })
    expect(splitSyncTime('12:00:00')).toEqual({ hour: '12', minute: '00', period: 'PM' })
    expect(splitSyncTime('18:00:00')).toEqual({ hour: '6', minute: '00', period: 'PM' })
    expect(splitSyncTime('07:30:00')).toEqual({ hour: '7', minute: '30', period: 'AM' })
  })
})

describe('joinSyncTime', () => {
  it('sends 12 AM as midnight and 12 PM as noon', () => {
    expect(joinSyncTime({ hour: '12', minute: '00', period: 'AM' })).toBe('00:00:00')
    expect(joinSyncTime({ hour: '12', minute: '30', period: 'PM' })).toBe('12:30:00')
  })

  it('gives back every one of the 48 choices it is handed, after a round trip through the saved time', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SYNC_TIME_HOURS),
        fc.constantFrom(...SYNC_TIME_MINUTES),
        fc.constantFrom(...SYNC_TIME_PERIODS),
        (hour, minute, period) => {
          expect(splitSyncTime(joinSyncTime({ hour, minute, period }))).toEqual({ hour, minute, period })
        },
      ),
    )
  })
})
