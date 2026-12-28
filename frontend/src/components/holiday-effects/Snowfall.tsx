import type { CSSProperties } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useHolidayEffects } from '@/hooks/useHolidayEffects'

const SNOWFLAKE_COUNT = 24
const SNOW_FADE_SECONDS = 0.6

// Multiplying by numbers that share no factor with the ranges scatters the flakes evenly while keeping
// them the same on every load. The negative delay starts each flake partway down, so the first frame
// already shows snow across the whole screen
const SNOWFLAKES = Array.from({ length: SNOWFLAKE_COUNT }, (_, index) => {
  const fallSeconds = 18 + ((index * 7) % 13)
  return {
    left: `${(index * 37 + 5) % 100}%`,
    width: 3 + (index % 4),
    height: 3 + (index % 4),
    opacity: 0.35 + ((index * 3) % 5) * 0.08,
    animationDuration: `${fallSeconds}s`,
    animationDelay: `-${(index * 11) % fallSeconds}s`,
    '--app-snow-drift': `${((index * 17) % 61) - 30}px`,
  } as CSSProperties
})

/**
 * Draws small flakes drifting down behind the page's cards over Christmas. Reduced motion shows none,
 * since a flake that never falls reads as a speck on the screen
 */
export function Snowfall() {
  const { shownHoliday } = useHolidayEffects()
  const shouldReduceMotion = useReducedMotion()

  return (
    <AnimatePresence>
      {shownHoliday === 'christmas' && !shouldReduceMotion && (
        <motion.div
          className="pointer-events-none fixed inset-0 overflow-hidden"
          data-testid="snowfall"
          aria-hidden
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: SNOW_FADE_SECONDS, ease: 'easeOut' }}
        >
          {SNOWFLAKES.map((style, index) => (
            <span key={index} className="app-snowflake" style={style} />
          ))}
        </motion.div>
      )}
    </AnimatePresence>
  )
}
