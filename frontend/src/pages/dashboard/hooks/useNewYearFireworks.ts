import { useCallback, useEffect, useState } from 'react'
import { useIsFetching } from '@tanstack/react-query'
import { useReducedMotion } from 'motion/react'
import { useHolidayEffects } from '@/hooks/useHolidayEffects'
import { readStoredValue, writeStoredValue } from '@/utils/browserStorage'

const FIREWORKS_YEAR_KEY = 'lumina:holidays:fireworksYear'

// Lets the charts finish drawing themselves, so the page is still by the time it is blurred
const SETTLE_MS = 1500

/**
 * Starts the New Year fireworks once the dashboard has loaded, once a year in each browser
 *
 * The year is saved as they start, so leaving or reloading partway doesn't play them again
 */
export function useNewYearFireworks(): { playing: boolean; endFireworks: () => void } {
  const { shownHoliday, year } = useHolidayEffects()
  const shouldReduceMotion = useReducedMotion()
  const isLoading = useIsFetching() > 0
  const [checkedYear, setCheckedYear] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const isDue = shownHoliday === 'new-year' && !shouldReduceMotion && checkedYear !== year

  useEffect(() => {
    if (!isDue || isLoading) return
    const timer = setTimeout(() => {
      setCheckedYear(year)
      // Read only now, since another tab may have played them after this one opened
      if (readStoredValue(FIREWORKS_YEAR_KEY) === year) return
      writeStoredValue(FIREWORKS_YEAR_KEY, year)
      setPlaying(true)
    }, SETTLE_MS)
    return () => clearTimeout(timer)
  }, [isDue, isLoading, year])

  const endFireworks = useCallback(() => setPlaying(false), [])
  return { playing, endFireworks }
}
