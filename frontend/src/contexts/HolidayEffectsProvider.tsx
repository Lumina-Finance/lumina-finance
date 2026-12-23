import { useMemo, useState, type ReactNode } from 'react'
import { HolidayEffectsContext, type HolidayEffectsValue } from '@/contexts/HolidayEffectsContext'
import { useTodayYmd } from '@/hooks/useTodayYmd'
import { readStoredValue, writeStoredValue } from '@/utils/browserStorage'
import { getHoliday } from '@/utils/holidays'

const HOLIDAY_EFFECTS_KEY = 'lumina:settings:holidayEffects'

/**
 * Shares today's holiday and whether its effects are turned on
 *
 * The choice belongs to the browser rather than the user, so it lives only in local storage and holds
 * for everyone who signs in there
 */
export function HolidayEffectsProvider({ children }: { children: ReactNode }) {
  const today = useTodayYmd()
  const holiday = getHoliday(today)
  const year = today.slice(0, 4)
  const [effectsOn, setEffectsOn] = useState(() => readStoredValue(HOLIDAY_EFFECTS_KEY) !== 'false')

  const value = useMemo<HolidayEffectsValue>(
    () => ({
      holiday,
      year,
      effectsOn,
      setEffectsOn: (on) => {
        writeStoredValue(HOLIDAY_EFFECTS_KEY, String(on))
        setEffectsOn(on)
      },
    }),
    [holiday, year, effectsOn],
  )

  return <HolidayEffectsContext.Provider value={value}>{children}</HolidayEffectsContext.Provider>
}
