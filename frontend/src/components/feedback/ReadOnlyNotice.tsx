import { Lock } from 'lucide-react'
import { useReadOnlyNotice, type ReadOnlyNotice as Notice } from '@/api/user'
import { InfoCallout } from '@/components/InfoCallout'
import { NoticeRegion } from '@/components/feedback/NoticeRegion'

export const READ_ONLY_TITLE = 'Your data is read-only'

/**
 * Tells a user who may only read their data why, at the top of the page content on every page
 *
 * The reason and the link are the server's own words, shown as they are
 */
export function ReadOnlyNotice() {
  return <ReadOnlyNoticeView notice={useReadOnlyNotice()} />
}

/** Draws the notice for a server's answer, or nothing while the user may change their data */
export function ReadOnlyNoticeView({ notice }: { notice: Notice | null }) {
  return (
    <NoticeRegion noticeKey="read-only">
      {notice && (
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
      )}
    </NoticeRegion>
  )
}
