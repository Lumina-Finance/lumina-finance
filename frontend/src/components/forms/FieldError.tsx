import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { FIELD_ERROR_TEXT_CLASS_NAME } from '@/components/forms/fieldErrorText'
import { joinClassNames } from '@/utils/classNames'

interface FieldErrorProps {
  /** The problem with the field, or nothing while the field is fine. A changed message replaces the old one */
  message?: string | false | null
  /** Lets the field point to the message as its description */
  id?: string
  className?: string
  /** Left for a message under its field, so it reads from the field's start */
  align?: 'left' | 'right'
  /** Grows and shrinks the message's own height as it comes and goes, without the sideways slide, for a heading row that gets taller when the message wraps or a message under its field */
  collapse?: boolean
  /** Fades a message out before the one replacing it fades in, so the two never share the row, since they would wrap it or cross */
  sequential?: boolean
  /** Called once a message that was shown has finished leaving */
  onExitComplete?: () => void
}

/**
 * The message a field shows when its input is missing or wrong. On the field's label row it fades in from
 * the right, and under the field or on a heading row it opens in place
 */
export function FieldError({
  message,
  id,
  className,
  align = 'right',
  collapse,
  sequential,
  onExitComplete,
}: FieldErrorProps) {
  const shouldReduceMotion = useReducedMotion() ?? false

  // A heading row sits against the clipped edge of its column, so its message grows in place instead of sliding
  const moved = collapse ? { height: 0 } : { x: 4 }
  const hidden = shouldReduceMotion ? { opacity: 0 } : { opacity: 0, ...moved }
  const shown = collapse ? { opacity: 1, height: 'auto' } : { opacity: 1, x: 0 }
  return (
    <AnimatePresence initial={false} mode={sequential ? 'wait' : 'sync'} onExitComplete={onExitComplete}>
      {message && (
        <motion.p
          key={message}
          id={id}
          role="alert"
          className={joinClassNames(
            align === 'left' ? 'text-left' : 'text-right',
            FIELD_ERROR_TEXT_CLASS_NAME,
            className,
          )}
          style={{ color: 'var(--app-negative)' }}
          initial={hidden}
          animate={shown}
          exit={hidden}
          transition={{ duration: 0.15 }}
        >
          {message}
        </motion.p>
      )}
    </AnimatePresence>
  )
}
