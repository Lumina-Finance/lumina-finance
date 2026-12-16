import type { ReactNode } from 'react'
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from 'motion/react'
import { CONTENT_EASE_CURVE, CONTENT_EASE_MS } from '@/utils/widthEase'

interface RevealProps {
  // Shown while truthy. Content that turns falsy shrinks away before it leaves the page
  children: ReactNode
  className?: string
  // Room inside the box, such as the gap above Discard and Save. A box whose height eases to and from zero
  // carries no padding of its own, since padding would stay behind at either end
  innerClassName?: string
}

/**
 * The content inside a reveal. Content shrinking away stays on screen for a moment but is gone for the user,
 * so a screen reader and the keyboard skip it, and Discard and Save moving from one row to the next never
 * show twice to them
 */
export function RevealContent({ className, children }: { className?: string; children: ReactNode }) {
  const isPresent = useIsPresent()
  return (
    <div className={className} inert={!isPresent} aria-hidden={isPresent ? undefined : true}>
      {children}
    </div>
  )
}

/**
 * Grows its content open and shrinks it shut, so fields and buttons in the Security list never snap in or out
 *
 * The content clips only while it moves, so a focus ring on a field at its edge shows once it is open. Content
 * present when the page opens shows at once, with no animation. With reduced motion turned on, the content
 * appears and goes at once
 */
export function Reveal({ children, className, innerClassName }: RevealProps) {
  const reducedMotion = useReducedMotion()
  const closed = { height: 0, opacity: 0, overflow: 'hidden' }

  return (
    <AnimatePresence initial={false}>
      {children ? (
        <motion.div
          key="reveal"
          className={className}
          initial={closed}
          animate={{ height: 'auto', opacity: 1, transitionEnd: { overflow: 'visible' } }}
          exit={closed}
          transition={{ duration: reducedMotion ? 0 : CONTENT_EASE_MS / 1000, ease: CONTENT_EASE_CURVE }}
        >
          <RevealContent className={innerClassName}>{children}</RevealContent>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
