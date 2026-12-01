import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Lock } from 'lucide-react'
import { useReadOnlyNotice, type ReadOnlyNotice as Notice } from '@/api/user'
import { InfoCallout } from '@/components/InfoCallout'

export const READ_ONLY_TITLE = 'Your data is read-only'

const NOTICE_EASE = [0.22, 1, 0.36, 1] as const
const NOTICE_SECONDS = 0.3

/**
 * Tells a user who may only read their data why, at the top of the page content on every page
 *
 * The reason and the link are the server's own words, shown as they are. The region is always present
 * and empty while the user may change their data, so a screen reader announces the notice as it appears
 */
export function ReadOnlyNotice() {
  return <ReadOnlyNoticeView notice={useReadOnlyNotice()} />
}

/** Draws the notice for a server's answer, or nothing while the user may change their data */
export function ReadOnlyNoticeView({ notice }: { notice: Notice | null }) {
  const shouldReduceMotion = useReducedMotion() ?? false
  const duration = shouldReduceMotion ? 0 : NOTICE_SECONDS

  // Below the width where the sidebar shows, the menu button floats over the top right of the page, so
  // the region stops short of it, as the update notice's does
  return (
    <div role="status" className="max-[1049px]:pr-14">
      <AnimatePresence initial={false}>
        {notice && (
          <motion.div
            key="read-only"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration, ease: NOTICE_EASE }}
            className="overflow-hidden"
          >
            <div className="pb-4 text-pretty">
              <InfoCallout icon={Lock} title={READ_ONLY_TITLE}>
                {notice.reason}
                {notice.link_label && notice.link_url && (
                  <>
                    {' '}
                    <a
                      href={notice.link_url}
                      target="_blank"
                      rel="noreferrer"
                      className="app-inline-link font-medium underline underline-offset-2"
                    >
                      {notice.link_label}
                    </a>
                  </>
                )}
              </InfoCallout>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
