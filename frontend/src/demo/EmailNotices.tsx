import { Mail, X } from 'lucide-react'
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import type { ShownEmail } from './bridge'
import { listenForEmails } from './emails'

const LINK = /(https?:\/\/\S+)/g

/**
 * Follows a link to the demo's own page inside the app, since loading the page again would start a
 * fresh demo and lose whatever the email confirms
 */
function followInApp(event: MouseEvent<HTMLAnchorElement>): void {
  const target = new URL(event.currentTarget.href)
  if (target.origin !== location.origin) return
  event.preventDefault()
  history.pushState(null, '', target.pathname + target.search + target.hash)
  dispatchEvent(new PopStateEvent('popstate'))
}

/** The email's text, with each link to the demo's own page followed inside the app */
function EmailText({ text }: { text: string }) {
  const parts: ReactNode[] = text.split(LINK).map((part, index) => {
    if (index % 2 === 0) return part
    const isOwn = part.startsWith(location.origin)
    return isOwn ? (
      <a key={index} href={part} onClick={followInApp} className="break-all underline">
        {part}
      </a>
    ) : (
      <span key={index} className="break-all">
        {part}
      </span>
    )
  })
  return <p className="mt-1 whitespace-pre-line text-sm">{parts}</p>
}

/**
 * Shows each email the app sends in a notice at the foot of the page, since the demo has nowhere to
 * send it. A notice stays until the visitor closes it or the next email replaces it, since a stack of
 * notices would cover the page, and a screen reader announces each as it appears
 */
export function EmailNotices() {
  const [emails, setEmails] = useState<(ShownEmail & { key: number })[]>([])

  useEffect(() => {
    let nextKey = 0
    return listenForEmails((email) => setEmails([{ ...email, key: nextKey++ }]))
  }, [])

  return (
    <div
      role="status"
      className="fixed bottom-4 right-4 z-toast flex max-h-[80vh] w-[min(26rem,calc(100vw-2rem))] flex-col gap-3 overflow-y-auto"
    >
      {emails.map((email) => (
        <section
          key={email.key}
          aria-label={`Email to ${email.recipient}`}
          className="rounded-xl p-4 text-left shadow-lg"
          style={{
            background: 'var(--app-surface)',
            color: 'var(--app-text)',
            border: '1px solid var(--app-border)',
          }}
        >
          <div className="flex items-start gap-3">
            <Mail size={18} className="mt-0.5 shrink-0" style={{ color: 'var(--app-accent)' }} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-xs" style={{ color: 'var(--app-text-muted)' }}>
                The demo sends no email. This one went to {email.recipient}
              </p>
              <h2 className="mt-1 text-sm font-semibold">{email.subject}</h2>
              <EmailText text={email.text} />
            </div>
            <button
              type="button"
              aria-label="Close the email"
              className="shrink-0 rounded-md p-1"
              style={{ color: 'var(--app-text-muted)' }}
              onClick={() => setEmails((shown) => shown.filter((other) => other.key !== email.key))}
            >
              <X size={16} aria-hidden />
            </button>
          </div>
        </section>
      ))}
    </div>
  )
}
