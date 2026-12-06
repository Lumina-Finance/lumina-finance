import type { BaseBudget, Budget, RecurrenceFreq } from '@/api/budgets'
import type { BudgetFormState } from '@/pages/budgets/types'
import {
  DATE_FORMATS,
  addDays,
  addMonths,
  formatDate,
  formatDateRange,
  formatUnreadableRange,
  formatYmd,
  getDaysInMonth,
  getWeekdayIndex,
  getYmdTime,
  parseYmd,
} from '@/utils/date'

/**
 * Formats a period date for the short labels in budget UI
 */
function formatPeriodDate(date: Date) {
  return formatDate(date, DATE_FORMATS.monthDayYear)
}

/**
 * Converts a period start date into the backend recurrence anchor fields
 */
export function recurrenceAnchorsFromStart(freq: RecurrenceFreq, periodStart: string) {
  const start = parseYmd(periodStart)
  // A period start comes from a date column or a field that clamps to a real day, so this guards the
  // type rather than a case seen in practice. The backend refuses an unreadable period_start
  // whatever anchors accompany it, so leaving them unset adds no second failure
  if (!start) return { recurrence_weekday: null, recurrence_dom: null, recurrence_month: null }

  const day = start.getDate()

  // The backend stores weekly anchors with Monday as 0, the same count getWeekdayIndex keeps
  if (freq === 'weekly') {
    return { recurrence_weekday: getWeekdayIndex(start), recurrence_dom: null, recurrence_month: null }
  }

  if (freq === 'monthly') {
    return { recurrence_weekday: null, recurrence_dom: day, recurrence_month: null }
  }

  return { recurrence_weekday: null, recurrence_dom: day, recurrence_month: start.getMonth() + 1 }
}

/**
 * Derives the inclusive end date for one-off budgets from the selected cadence, or null when the
 * start is not a real date
 */
export function oneOffPeriodEnd(form: BudgetFormState): Date | null {
  const start = parseYmd(form.periodStart)
  if (!start) return null

  if (form.recurrenceFreq === 'weekly') {
    return addDays(start, 6)
  }

  if (form.recurrenceFreq === 'monthly') {
    return addDays(addMonths(start, 1), -1)
  }

  return addDays(addMonths(start, 12), -1)
}

/**
 * Builds the live cadence sentence shown while users edit budget period settings
 */
export function cadenceSummary(form: BudgetFormState) {
  const length = Number(form.instanceLength)
  const safeLength = Number.isFinite(length) && length > 0 ? length : 1
  const name = form.name.trim() || 'Untitled'

  const start = parseYmd(form.periodStart)

  if (!form.recurs) {
    if (!form.periodStart) return `"${name}" is one-off`

    const end = oneOffPeriodEnd(form)
    if (!start || !end) return `"${name}" is one-off starting ${form.periodStart}`

    return `"${name}" is one-off starting ${formatPeriodDate(start)} and ending ${formatPeriodDate(end)}`
  }

  let cadence: string
  if (form.recurrenceFreq === 'weekly') {
    cadence = safeLength === 1 ? 'weekly' : `every ${safeLength} weeks`
  } else if (form.recurrenceFreq === 'monthly') {
    cadence = safeLength === 1 ? 'monthly' : `every ${safeLength} months`
  } else {
    cadence = safeLength === 1 ? 'yearly' : `every ${safeLength} years`
  }

  const startLabel = start ? formatPeriodDate(start) : form.periodStart || 'the selected start date'

  return `"${name}" will repeat ${cadence} starting ${startLabel}`
}

/**
 * Formats the recurrence cadence used in budget cards and details metadata
 */
export function budgetCadenceLabel(baseBudget: BaseBudget) {
  if (!baseBudget.recurs) return 'One-off'
  if (baseBudget.instance_length === 1) {
    return baseBudget.recurrence_freq[0].toUpperCase() + baseBudget.recurrence_freq.slice(1)
  }
  return `Every ${baseBudget.instance_length} ${baseBudget.recurrence_freq === 'yearly' ? 'years' : `${baseBudget.recurrence_freq.slice(0, -2)}s`}`
}

/**
 * Formats a budget period range for compact card and modal labels
 */
export function formatBudgetPeriod(period: Pick<Budget, 'period_start' | 'period_end'> | undefined) {
  if (!period) return 'No period yet'
  const start = parseYmd(period.period_start)
  const end = parseYmd(period.period_end)
  if (!start || !end) return formatUnreadableRange(period.period_start, period.period_end)
  return formatDateRange(start, end, DATE_FORMATS.monthDayYear)
}

/** The settings that decide where each period of a recurring budget starts */
type BudgetCadence = Pick<BaseBudget, 'recurrence_freq' | 'instance_length' | 'recurrence_dom'>

/**
 * Converts monthly and yearly recurrence intervals into whole months
 */
function periodLengthInMonths(baseBudget: BudgetCadence) {
  if (baseBudget.recurrence_freq === 'monthly') return baseBudget.instance_length
  if (baseBudget.recurrence_freq === 'yearly') return baseBudget.instance_length * 12
  return 0
}

/**
 * Advances a period start by one configured recurrence interval
 */
function addBudgetPeriod(start: Date, baseBudget: BudgetCadence) {
  if (baseBudget.recurrence_freq === 'weekly') {
    return addDays(start, baseBudget.instance_length * 7)
  }

  // The backend re-anchors every period to recurrence_dom capped to the target month, so a dom-31 series
  // re-expands after a short month (Feb28 -> Mar31) instead of sticking at the clamped day addMonths returned
  const advanced = addMonths(start, periodLengthInMonths(baseBudget))
  const anchorDom = baseBudget.recurrence_dom ?? start.getDate()
  return new Date(advanced.getFullYear(), advanced.getMonth(), Math.min(anchorDom, getDaysInMonth(advanced)))
}

/**
 * Formats the inclusive period range that starts at the supplied date
 */
function formatPeriodRange(start: Date, baseBudget: BaseBudget) {
  const nextStart = addBudgetPeriod(start, baseBudget)
  return formatDateRange(start, addDays(nextStart, -1), DATE_FORMATS.monthDayYear)
}

/**
 * Returns the period start that immediately follows the supplied start after one recurrence cycle,
 * or null when the supplied start is not a real date
 */
export function nextRecurringPeriodStart(baseBudget: BaseBudget, periodStart: string) {
  const start = parseYmd(periodStart)
  if (!start) return null

  return formatYmd(addBudgetPeriod(start, baseBudget))
}

/**
 * Returns the next two recurrence ranges shown on budget cards
 */
export function nextBudgetPeriods(baseBudget: BaseBudget, latestPeriod: Budget | undefined) {
  // Archived and read-only budgets start no new period, so there is nothing upcoming to preview
  if (!baseBudget.recurs || !latestPeriod || baseBudget.is_archived || baseBudget.read_only_reason) return []

  // A stored start that is not a real date previews nothing, rather than previewing dates stepped
  // from a day the calendar rolled forward
  const latestStart = parseYmd(latestPeriod.period_start)
  if (!latestStart) return []

  const nextStart = addBudgetPeriod(latestStart, baseBudget)
  const followingStart = addBudgetPeriod(nextStart, baseBudget)

  return [formatPeriodRange(nextStart, baseBudget), formatPeriodRange(followingStart, baseBudget)]
}

/**
 * Counts a recurring series' periods from its first start to the one holding today, as the backend
 * creates them, stopping once the count passes stopAfter. Returns null when either day is not a real date
 */
export function countRecurringPeriodsThrough(
  cadence: BudgetCadence,
  periodStart: string,
  today: string,
  stopAfter: number,
) {
  const start = parseYmd(periodStart)
  if (!start || !parseYmd(today)) return null

  // Starts are compared by the day they name, as missingRecurringPeriodStarts does
  const todayTime = getYmdTime(today)
  let count = 1
  let nextStart = addBudgetPeriod(start, cadence)
  while (count <= stopAfter && getYmdTime(formatYmd(nextStart)) <= todayTime) {
    count += 1
    nextStart = addBudgetPeriod(nextStart, cadence)
  }
  return count
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Finds the earliest first start from which a recurring series keeps within a limit of periods through
 * today, so a person refused a start that goes back too far is told the day that works
 *
 * Starting a series earlier never makes it shorter, so the day is found by halving the days between the
 * floor and today. The day returned always keeps within the limit. The search settles only on a day it
 * has counted itself, or on today, and today keeps within any limit of one or more. Returns null when
 * either bound is not a real date
 *
 * @param cadence - The series' frequency and period length. The start's own day anchors it
 * @param todayYmd - Today in the user's own zone, the last day a first start can take
 * @param floorYmd - The earliest day a start may take at all
 * @param limit - The most periods the series may hold through today
 */
export function getEarliestStartWithinPeriodLimit(
  cadence: Pick<BudgetCadence, 'recurrence_freq' | 'instance_length'>,
  todayYmd: string,
  floorYmd: string,
  limit: number,
) {
  const today = parseYmd(todayYmd)
  const floor = parseYmd(floorYmd)
  if (!today || !floor) return null

  const keepsWithinLimit = (day: Date) => {
    const start = formatYmd(day)
    const anchors = recurrenceAnchorsFromStart(cadence.recurrence_freq, start)
    const count = countRecurringPeriodsThrough(
      { ...cadence, recurrence_dom: anchors.recurrence_dom },
      start,
      todayYmd,
      limit,
    )
    return count !== null && count <= limit
  }

  // Today starts a series of one period, so it always keeps within the limit
  let low = 0
  let high = Math.round((today.getTime() - floor.getTime()) / DAY_MS)
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (keepsWithinLimit(addDays(floor, middle))) high = middle
    else low = middle + 1
  }

  return formatYmd(addDays(floor, low))
}

/**
 * Lists recurring period starts that should have existed by the supplied local day
 */
export function missingRecurringPeriodStarts(baseBudget: BaseBudget, latestPeriod: Budget | undefined, today: string) {
  if (!baseBudget.recurs || !latestPeriod) return []

  const todayDate = parseYmd(today)
  const latestStart = parseYmd(latestPeriod.period_start)

  // Creating periods from a start that is not a real date would write the rolled-forward day to the
  // backend, so nothing is created until the stored value is fixed
  if (!todayDate || !latestStart) return []

  const starts: string[] = []
  let nextStart = addBudgetPeriod(latestStart, baseBudget)

  // Create every elapsed start so stale budgets catch up after multiple missed cycles. Each start is
  // compared by the day it names rather than its time, since a week stepped on from a day whose
  // midnight a clock change skipped keeps that later hour and would otherwise miss a start due today
  const todayTime = getYmdTime(today)
  while (getYmdTime(formatYmd(nextStart)) <= todayTime) {
    starts.push(formatYmd(nextStart))
    nextStart = addBudgetPeriod(nextStart, baseBudget)
  }

  return starts
}
