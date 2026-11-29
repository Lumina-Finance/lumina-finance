import { motion } from 'motion/react'
import { AUTH_VIEW_TRANSITION } from '@/pages/auth/constants/authAnimations'
import { focusWhenShown } from '@/utils/focusWhenShown'

type CheckYourEmailProps = {
  /** The address the confirmation link was sent to */
  email: string
  /** True when a link was already asked for today, so the newest one is the one to use */
  repeated?: boolean
  onBack: () => void
}

/**
 * Tells a person who asked to create an account that the confirmation link is on its way
 *
 * The same view follows a password sign-up and a provider sign-up, and says the same thing whether or
 * not the address already has an account
 */
export function CheckYourEmail({ email, repeated = false, onBack }: CheckYourEmailProps) {
  return (
    <motion.div ref={focusWhenShown} tabIndex={-1} className="mt-5 space-y-6 outline-none" {...AUTH_VIEW_TRANSITION}>
      <p className="text-base font-medium" role="status">
        Check your email to finish creating your account
      </p>
      <p className="text-sm" style={{ color: 'var(--app-text-muted)' }}>
        We've sent a message to {email}. Open its link to finish creating your account before you log in. Check your
        spam folder if it does not arrive.
      </p>
      {repeated && (
        <p className="text-sm" style={{ color: 'var(--app-text-muted)' }}>
          Already asked for a link today? Use the newest one in your inbox or spam folder.
        </p>
      )}
      <button
        type="button"
        onClick={onBack}
        className="font-medium underline underline-offset-2 transition-control"
        style={{ color: 'var(--app-accent)' }}
      >
        Back to login
      </button>
    </motion.div>
  )
}
