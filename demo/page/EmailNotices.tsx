import { Mail, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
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
      <a
        key={index}
        href={part}
        onClick={followInApp}
        // One line cut short, since a long link's token would wrap into ragged lines. The link has its line
        // to itself, so it moves back by the room the shared class leaves beside it for the ring, and its text
        // starts level with the paragraph while the ring keeps clear of the line above
        className="app-inline-link ml-[calc(var(--app-focus-offset)*-1)] inline-block max-w-full truncate align-bottom font-medium underline underline-offset-2 transition-control"
        style={{ color: 'var(--app-accent)' }}
      >
        {part}
      </a>
    ) : (
      <span key={index} className="break-words">
        {part}
      </span>
    )
  })
  return <p className="mt-1 whitespace-pre-line text-sm text-pretty">{parts}</p>
}

/**
 * Shows each email the app sends in a notice at the foot of the page, since the demo has nowhere to
 * send it. A notice looks and moves as the app's own messages do, and stays until the visitor closes
 * it or the next email replaces it, since a stack of notices would cover the page. A screen reader
 * announces each as it appears, and the app's messages rise above the notices
 */
export function EmailNotices() {
  const [emails, setEmails] = useState<(ShownEmail & { key: number })[]>([])
  const shouldReduceMotion = useReducedMotion() ?? false

  useEffect(() => {
    let nextKey = 0
    return listenForEmails((email) => setEmails([{ ...email, key: nextKey++ }]))
  }, [])

  return (
    <div
      role="status"
      data-toast-keep-clear={emails.length > 0 ? '' : undefined}
      className="fixed bottom-5 right-5 z-toast flex max-h-[80vh] w-[min(26rem,calc(100vw-2.5rem))] flex-col gap-3 overflow-y-auto"
    >
      {/* The shown notice leaves before the next arrives, so the two never share the corner */}
      <AnimatePresence initial={false} mode="wait">
        {emails.map((email) => (
          <motion.section
            key={email.key}
            aria-label={`Email to ${email.recipient}`}
            className="rounded-xl px-4 py-3 text-left shadow-lg"
            style={{
              background: 'var(--app-bg)',
              border: '1px solid var(--app-border-strong)',
              color: 'var(--app-text)',
            }}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: shouldReduceMotion ? 0 : 0.16 }}
          >
            {/* The app sets an icon 8px from its text */}
            <div className="flex items-start gap-2">
              <span
                className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
                style={{ background: 'var(--app-accent)', color: 'var(--app-bg)' }}
              >
                <Mail size={14} strokeWidth={2.5} aria-hidden />
              </span>
              <div className="min-w-0 flex-1 py-0.5">
                <h2 className="text-sm font-semibold leading-5 text-pretty">{email.subject}</h2>
                <p className="mt-1 text-xs leading-5" style={{ color: 'var(--app-text-muted)' }}>
                  The demo sends no email. This one went to {email.recipient}
                </p>
                <EmailText text={email.text} />
              </div>
              <button
                type="button"
                aria-label="Close the email"
                className="app-icon-button -mr-1 mt-0.5 h-6 w-6 shrink-0"
                onClick={() => setEmails((shown) => shown.filter((other) => other.key !== email.key))}
              >
                <X size={14} aria-hidden />
              </button>
            </div>
          </motion.section>
        ))}
      </AnimatePresence>
    </div>
  )
}
