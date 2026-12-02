import { RefreshCw } from 'lucide-react'
import { useServerNotice, type ServerNotice as Notice } from '@/api/version'
import { INFO_CALLOUT_ACTION_CLASS, InfoCallout } from '@/components/InfoCallout'
import { NoticeRegion } from '@/components/feedback/NoticeRegion'

export const UPDATE_MESSAGE =
  'A new version of Lumina Finance is available. Please save your work and reload to update.'

function reload() {
  window.location.reload()
}

/**
 * Tells the user when the server runs another version than this page, at the top of the page content
 *
 * It never interrupts what the user is doing: it takes no focus, covers nothing and doesn't reload by
 * itself, so a form keeps its input until the user presses Reload. A maintenance shows nothing here,
 * since the maintenance screen covers the whole app instead
 */
export function ServerNotice() {
  return <ServerNoticeView notice={useServerNotice()} />
}

/** Draws the update notice, or nothing for any other notice */
export function ServerNoticeView({ notice }: { notice: Notice | null }) {
  return (
    <NoticeRegion noticeKey="update">
      {notice === 'update' && (
        <InfoCallout
          icon={RefreshCw}
          action={
            <button type="button" className={INFO_CALLOUT_ACTION_CLASS} onClick={reload}>
              Reload
            </button>
          }
        >
          {UPDATE_MESSAGE}
        </InfoCallout>
      )}
    </NoticeRegion>
  )
}
