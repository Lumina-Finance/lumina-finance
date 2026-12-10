import type { ReactNode } from 'react'
import { useIsPresent } from 'motion/react'

interface InertWhileLeavingProps {
  children: ReactNode
  className?: string
}

/**
 * Holds its content out of the tab order and away from screen readers once its `AnimatePresence` parent has
 * removed it, so a control still drawn while it animates away can't be reached
 */
export default function InertWhileLeaving({ children, className }: InertWhileLeavingProps) {
  const isPresent = useIsPresent()
  return (
    <div className={className} inert={!isPresent}>
      {children}
    </div>
  )
}
