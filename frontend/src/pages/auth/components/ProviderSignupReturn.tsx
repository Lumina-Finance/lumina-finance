import { useEffect, useRef, useState } from 'react'
import { motion } from 'motion/react'
import { ApiError } from '@/api/auth'
import { beginOidcSignIn } from '@/api/oidc'
import { AUTH_VIEW_TRANSITION } from '@/pages/auth/constants/authAnimations'

type ProviderSignupReturnProps = {
  /** The provider the sign-up started with, named in the emailed link */
  slug: string
  /** The emailed link's token, sent with the sign-in so its return creates the account */
  token: string
  /** Called when the server refuses the link, or no longer offers its provider */
  onLinkRefused: () => void
}

/**
 * Sends a person who opened a provider sign-up's emailed link back through that provider at once
 *
 * The account is created only when the same provider identity returns, so the link still signs in at the
 * provider, with no button to press. "here" starts the sign-in again when the first try didn't leave the page
 */
export function ProviderSignupReturn({ slug, token, onLinkRefused }: ProviderSignupReturnProps) {
  const [failed, setFailed] = useState(false)
  const startedRef = useRef(false)
  // One try at a time, and none once the page is leaving. Each try's answer sets a binding cookie that
  // replaces the one before, so a second try could leave with an address whose cookie was overwritten
  const busyRef = useRef(false)

  const start = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setFailed(false)
    try {
      const { authorization_url } = await beginOidcSignIn(slug, token)
      // Stays busy, since the page is leaving for the provider
      window.location.assign(authorization_url)
    } catch (signInError) {
      busyRef.current = false
      if (signInError instanceof ApiError && (signInError.status === 400 || signInError.status === 404)) {
        onLinkRefused()
        return
      }
      setFailed(true)
    }
  }

  useEffect(() => {
    if (startedRef.current) return
    startedRef.current = true
    void start()
  })

  return (
    <motion.div className="mt-5 space-y-4" {...AUTH_VIEW_TRANSITION}>
      <p className="text-sm" style={{ color: 'var(--app-text-muted)' }} role="status">
        We are taking you back to the app now. If this doesn't work automatically, click{' '}
        <button
          type="button"
          onClick={() => void start()}
          className="app-inline-link font-medium underline underline-offset-2 transition-control"
          // The link's padding leaves room for its focus ring. The space before it already holds that room, so this
          // margin takes the left padding back, and the right padding keeps the ring off the full stop
          style={{ color: 'var(--app-accent)', marginInlineStart: 'calc(var(--app-focus-offset) * -1)' }}
        >
          here
        </button>
        .
      </p>
      {failed && (
        <p className="text-sm" style={{ color: 'var(--app-negative)' }} role="alert">
          Could not reach the sign-in provider.
        </p>
      )}
    </motion.div>
  )
}
