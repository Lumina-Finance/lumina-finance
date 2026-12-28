import { useContext } from 'react'
import { HolidayEffectsContext, type HolidayEffectsValue } from '@/contexts/HolidayEffectsContext'
import type { Holiday } from '@/utils/holidays'

/**
 * Exposes today's holiday and the switch for its effects, with `shownHoliday` as the holiday to draw. That
 * one is null while the effects are turned off
 */
export function useHolidayEffects(): HolidayEffectsValue & { shownHoliday: Holiday | null } {
  const value = useContext(HolidayEffectsContext)
  return { ...value, shownHoliday: value.effectsOn ? value.holiday : null }
}
