/**
 * Tests which days a holiday effect runs, so an edit to the dates can't leave one showing a day early
 * or lingering after the holidays
 */
import { describe, expect, it } from 'vitest'
import { getHoliday } from '@/utils/holidays'

describe('getHoliday', () => {
  it.each([
    ['2026-12-21', null],
    ['2026-12-22', 'christmas'],
    ['2026-12-28', 'christmas'],
    ['2026-12-29', null],
    ['2026-12-31', null],
    ['2027-01-01', 'new-year'],
    ['2027-01-05', 'new-year'],
    ['2027-01-06', null],
    ['2031-12-25', 'christmas'],
  ])('reads %s as %s', (ymd, holiday) => {
    expect(getHoliday(ymd)).toBe(holiday)
  })
})
