import { useRef, type ReactNode } from 'react'
import { motion, useIsPresent, useReducedMotion } from 'motion/react'
import {
  COLLAPSIBLE_SECTION_EASE,
  COLLAPSIBLE_SECTION_TRANSITION_SECONDS,
} from '@/components/collapsible-section/motion'

interface RevealRowProps {
  children: ReactNode
  testId?: string

  /** The padding that spaces this row from its neighbour, for a list that wants other than the default */
  spacingClassName?: string

  /** Places the clipping box itself, such as a negative margin that, with padding to match, lets the content draw
      past the list's edges without being cut off */
  className?: string

  /** Told once the row has finished growing into place, with the row itself, such as to scroll it into view */
  onShown?: (row: HTMLElement | null) => void
}

/**
 * Grows into place when it mounts and collapses away when its parent's `AnimatePresence` removes it, so
 * a row or field that joins or leaves moves the content beneath it smoothly rather than snapping. It
 * uses the timing the collapsible sections use. The row spaces itself with padding, since a margin or
 * a gap between siblings would still snap as the row goes. It clips only while it moves, so at rest an
 * open dropdown list or a focus ring inside it draws past its edges
 */
export default function RevealRow({ children, testId, spacingClassName = 'pb-2', className, onShown }: RevealRowProps) {
  const rowRef = useRef<HTMLDivElement>(null)
  const isPresent = useIsPresent()
  const prefersReducedMotion = useReducedMotion()
  const transition = {
    duration: prefersReducedMotion ? 0 : COLLAPSIBLE_SECTION_TRANSITION_SECONDS,
    ease: COLLAPSIBLE_SECTION_EASE,
  }
  return (
    <motion.div
      ref={rowRef}
      initial={{ height: 0, opacity: 0, overflow: 'hidden' }}
      animate={{ height: 'auto', opacity: 1, transitionEnd: { overflow: 'visible' } }}
      exit={{ height: 0, opacity: 0, overflow: 'hidden' }}
      transition={transition}
      // Closing away also completes an animation, and there is nothing left to show then
      onAnimationComplete={() => isPresent && onShown?.(rowRef.current)}
      className={className}
      data-testid={testId}
    >
      <div className={spacingClassName}>{children}</div>
    </motion.div>
  )
}
