import { createContext } from 'react'
import type { Holiday } from '@/utils/holidays'

export interface HolidayEffectsValue {
  // The holiday whose dates include today, whether or not its effects are turned on
  holiday: Holiday | null
  // The year of the same day the holiday was read from, so the two never disagree around midnight
  year: string
  effectsOn: boolean
  setEffectsOn: (on: boolean) => void
}

// Outside the provider there is no holiday, so whatever decorates itself for one draws its plain look
export const HolidayEffectsContext = createContext<HolidayEffectsValue>({
  holiday: null,
  year: '',
  effectsOn: false,
  setEffectsOn: () => {},
})
