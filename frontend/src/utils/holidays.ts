export type Holiday = 'christmas' | 'new-year'

// The days each effect runs every year, first and last included, as "MM-DD" so they compare as text
const HOLIDAY_DATES: { holiday: Holiday; from: string; to: string }[] = [
  { holiday: 'christmas', from: '12-22', to: '12-28' },
  { holiday: 'new-year', from: '01-01', to: '01-05' },
]

/**
 * Returns the holiday whose effect runs on a "YYYY-MM-DD" day, or null on every other day
 */
export function getHoliday(ymd: string): Holiday | null {
  const monthDay = ymd.slice(5)
  return HOLIDAY_DATES.find(({ from, to }) => monthDay >= from && monthDay <= to)?.holiday ?? null
}
