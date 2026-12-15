import { useState } from 'react'
import { usePasskeys } from '@/api/passkeys'
import { useTotpStatus } from '@/api/two-factor'
import { MultiFactorModal } from '@/pages/settings/components/security-section/MultiFactorModal'

const BADGE_BASE_CLASS = 'rounded-full px-2 py-0.5 text-xs font-medium'

const ON_BADGE_STYLE = {
  backgroundColor: 'var(--app-positive-soft)',
  color: 'var(--app-positive)',
}

const OFF_BADGE_STYLE = {
  borderColor: 'var(--app-border)',
  color: 'var(--app-text-subtle)',
}

interface MultiFactorControlsProps {
  // False for an account that signs in only through a provider, which cannot hold a local factor
  hasPassword: boolean
}

/**
 * The security-card entry for multi-factor authentication: a status summary and a button that opens
 * the management modal where the authenticator app, passkeys, and recovery codes are managed
 *
 * A local factor only gates password and passkey sign-in, never a provider sign-in, which the provider
 * authenticates. A passwordless account has neither, so it cannot hold a factor and sees a reminder in
 * place of the controls
 */
export default function MultiFactorControls({ hasPassword }: MultiFactorControlsProps) {
  const status = useTotpStatus()
  const passkeys = usePasskeys()
  const [isModalOpen, setIsModalOpen] = useState(false)

  const isLoading = status.isLoading || passkeys.isLoading
  const isOn = (status.data?.totp_enabled ?? false) || (passkeys.data?.length ?? 0) > 0

  if (!hasPassword) {
    return (
      <div className="settings-line">
        <h3 className="settings-line-label">Multi-factor authentication</h3>
        <p className="settings-line-detail settings-line-span">
          Two-factor authentication is only requested when you sign in with a password or passkey. This account signs in
          through a provider, which handles authentication, so there's nothing to set up here. Set a password to enable
          it.
        </p>
      </div>
    )
  }

  return (
    <>
      <div className="settings-line">
        <h3 className="settings-line-label">Multi-factor authentication</h3>
        <p className="settings-line-detail">
          {!isLoading && (
            <span
              className={`${isOn ? BADGE_BASE_CLASS : `${BADGE_BASE_CLASS} border`} mr-2 inline-block`}
              style={isOn ? ON_BADGE_STYLE : OFF_BADGE_STYLE}
            >
              {isOn ? 'On' : 'Off'}
            </span>
          )}
          Protect sign-in with an authenticator app or a passkey, backed by one-time recovery codes.
        </p>
        <button
          type="button"
          onClick={() => setIsModalOpen(true)}
          disabled={isLoading}
          className="app-secondary-button shrink-0"
        >
          Manage
        </button>
      </div>

      <MultiFactorModal open={isModalOpen} onClose={() => setIsModalOpen(false)} />
    </>
  )
}
