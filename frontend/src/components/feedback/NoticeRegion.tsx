import type { ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'

const NOTICE_EASE = [0.22, 1, 0.36, 1] as const
const NOTICE_SECONDS = 0.3

type NoticeRegionProps = {
  /** Names the notice, so a new notice in the region animates in rather than replacing the last in place */
  noticeKey: string

  /** The notice, or nothing while there is nothing to say */
  children: ReactNode | null
}

/**
 * The region at the top of the page content that a notice slides into and out of
 *
 * The region is always present and empty while there is nothing to say, so a screen reader announces a
 * notice as it appears. It takes no focus and covers nothing
 */
export function NoticeRegion({ noticeKey, children }: NoticeRegionProps) {
  const shouldReduceMotion = useReducedMotion() ?? false
  const duration = shouldReduceMotion ? 0 : NOTICE_SECONDS

  // Below the width where the sidebar shows, the menu button floats over the top right of the page, so
  // the region stops short of it and nothing of the notice runs underneath
  return (
    <div role="status" className="max-[1049px]:pr-14">
      <AnimatePresence initial={false}>
        {children && (
          <motion.div
            key={noticeKey}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration, ease: NOTICE_EASE }}
            className="overflow-hidden"
          >
            <div className="pb-4 text-pretty">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
