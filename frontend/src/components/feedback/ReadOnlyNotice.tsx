import { Lock } from 'lucide-react'
import { useReadOnlyNotice, type ReadOnlyNotice as Notice } from '@/api/user'
import { useServerNotice } from '@/api/version'
import { InfoCallout } from '@/components/InfoCallout'
import { NoticeRegion } from '@/components/feedback/NoticeRegion'
import { MOBILE_NAVIGATION_QUERY, MOBILE_NAVIGATION_TOGGLE_SIZE_PX } from '@/components/navigation/constants/data'
import { useMediaQuery } from '@/hooks/useMediaQuery'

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
  const isNarrow = useMediaQuery(MOBILE_NAVIGATION_QUERY)

  return (
    <NoticeRegion noticeKey="read-only" isTop={isTop}>
      {notice && (isNarrow ? <CompactNotice notice={notice} /> : <FullNotice notice={notice} />)}
    </NoticeRegion>
  )
}

/** The title, reason and link in a callout, while the page has room for them */
function FullNotice({ notice }: { notice: Notice }) {
  return (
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
  )
}

/**
 * Only the title, in a bar as tall and as rounded as the menu button beside it. A screen reader still
 * hears the reason after the title
 */
function CompactNotice({ notice }: { notice: Notice }) {
  return (
    <div
      role="note"
      aria-label={notice.title}
      className="flex items-center gap-2 rounded-2xl px-3 text-sm font-semibold"
      style={{
        height: MOBILE_NAVIGATION_TOGGLE_SIZE_PX,
        backgroundColor: 'var(--app-accent-soft)',
        color: 'var(--app-text)',
      }}
    >
      <Lock size={16} strokeWidth={2} className="shrink-0" style={{ color: 'var(--app-accent)' }} aria-hidden />
      <span className="truncate">{notice.title}</span>
      <span className="sr-only">. {notice.reason}</span>
    </div>
  )
}
