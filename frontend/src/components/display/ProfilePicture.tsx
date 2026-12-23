import { AnimatePresence, motion } from 'motion/react'
import { ChristmasHat } from '@/components/holiday-effects/ChristmasHat'
import { useHolidayEffects } from '@/hooks/useHolidayEffects'
import { joinClassNames } from '@/utils/classNames'

const HAT_FADE_SECONDS = 0.3

/**
 * Draws a user's initials on the gold circle that stands for them, wearing a small hat over Christmas
 *
 * @param className - The circle's size, text size and any placement of its own
 */
export function ProfilePicture({ initials, className }: { initials: string; className: string }) {
  const { shownHoliday } = useHolidayEffects()

  return (
    <span
      className={joinClassNames('relative flex shrink-0 items-center justify-center rounded-full font-bold', className)}
      style={{
        background: 'linear-gradient(135deg, var(--app-avatar-start) 0%, var(--app-avatar-end) 100%)',
        color: 'var(--app-avatar-text)',
      }}
    >
      {initials}
      <AnimatePresence initial={false}>
        {shownHoliday === 'christmas' && (
          <motion.span
            className="pointer-events-none absolute inset-0"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: HAT_FADE_SECONDS, ease: 'easeOut' }}
          >
            <ChristmasHat />
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  )
}
