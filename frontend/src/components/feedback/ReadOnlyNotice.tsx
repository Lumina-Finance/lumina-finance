import { Lock } from 'lucide-react'
import { useReadOnlyNotice, type ReadOnlyNotice as Notice } from '@/api/user'
import { useServerNotice } from '@/api/version'
import { InfoCallout } from '@/components/InfoCallout'
import { NoticeRegion } from '@/components/feedback/NoticeRegion'

/**
 * Tells a user who may only read their data why, at the top of the page content on every page
 *
 * The title, the reason and the link are the server's own words, shown as they are
 */
export function ReadOnlyNotice() {
  // The update notice sits above this one, so while it shows this notice is second and keeps its gap
  return <ReadOnlyNoticeView notice={useReadOnlyNotice()} isTop={useServerNotice() !== 'update'} />
}

/**
 * Draws the notice for a server's answer, or nothing while the user may change their data
 *
 * @param notice - The server's answer, or null while the user may change their data
 * @param isTop - Whether no notice shows above this one, so it may rise to the menu button
 */
export function ReadOnlyNoticeView({ notice, isTop = true }: { notice: Notice | null; isTop?: boolean }) {
  return (
    <NoticeRegion noticeKey="read-only" isTop={isTop}>
      {notice && (
        <InfoCallout icon={Lock} title={notice.title}>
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
      )}
    </NoticeRegion>
  )
}
