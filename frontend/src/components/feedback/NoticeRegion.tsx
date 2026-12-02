import type { ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { MOBILE_NAVIGATION_QUERY, MOBILE_NAVIGATION_TOGGLE_TOP_PX } from '@/components/navigation/constants/data'
import { useMediaQuery } from '@/hooks/useMediaQuery'

const NOTICE_EASE = [0.22, 1, 0.36, 1] as const
const NOTICE_SECONDS = 0.3

// The page content's top padding below the width where the sidebar shows, the main element's `pt-6`
const NARROW_PAGE_TOP_PX = 24

type NoticeRegionProps = {
  /** Names the notice, so a new notice in the region animates in rather than replacing the last in place */
  noticeKey: string

  /** The notice, or nothing while there is nothing to say */
  children: ReactNode | null

  /**
   * Whether this notice is the top one on the page, so it may rise to the menu button. A notice under
   * another keeps its gap below the one above. Defaults to true
   */
  isTop?: boolean
}

/**
 * The region at the top of the page content that a notice slides into and out of
 *
 * The region is always present and empty while there is nothing to say, so a screen reader announces a
 * notice as it appears. It takes no focus and covers nothing
 */
export function NoticeRegion({ noticeKey, children, isTop = true }: NoticeRegionProps) {
  const shouldReduceMotion = useReducedMotion() ?? false
  const duration = shouldReduceMotion ? 0 : NOTICE_SECONDS
  // While the menu button shows, the top notice rises to the button's top edge, so the two line up.
  // Only a showing notice rises, so the page keeps its place while there is nothing to say
  const isNarrow = useMediaQuery(MOBILE_NAVIGATION_QUERY)
  const rise = isNarrow && isTop ? MOBILE_NAVIGATION_TOGGLE_TOP_PX - NARROW_PAGE_TOP_PX : 0

  // Below the width where the sidebar shows, the menu button floats over the top right of the page, so
  // the region stops short of it and nothing of the notice runs underneath
  return (
    <div role="status" className="max-[1049px]:pr-14">
      <AnimatePresence initial={false}>
        {children && (
          <motion.div
            key={noticeKey}
            initial={{ height: 0, opacity: 0, marginTop: 0 }}
            animate={{ height: 'auto', opacity: 1, marginTop: rise }}
            exit={{ height: 0, opacity: 0, marginTop: 0 }}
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
