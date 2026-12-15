import { useState } from 'react'
import { usePasskeys } from '@/api/passkeys'
import { useTotpStatus } from '@/api/two-factor'
import { useRelativeTime } from '@/hooks/useRelativeTime'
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
 * The security-card entry for multi-factor authentication: whether it's on, and beside that the state of
 * each way to confirm a sign-in, the authenticator app and the passkeys, with a button that opens the
 * window where they and the recovery codes are managed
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
  const totpOn = status.data?.totp_enabled ?? false
  const passkeyList = passkeys.data ?? []
  const isOn = totpOn || passkeyList.length > 0
  const lastPasskeyUse = passkeyList.reduce<string | null>(
    (latest, passkey) =>
      passkey.last_used_at !== null && (latest === null || passkey.last_used_at > latest) ? passkey.last_used_at : latest,
    null,
  )
  const lastPasskeyUseLabel = useRelativeTime(lastPasskeyUse)

  if (!hasPassword) {
    return (
      <div className="settings-line">
        <div className="settings-line-head">
          <h3 className="settings-line-label">Multi-factor authentication</h3>
        </div>
        <p className="settings-line-detail settings-line-span">
          Two-factor authentication is only requested when you sign in with a password or passkey. This account signs in
          through a provider, which handles authentication, so there's nothing to set up here. Set a password to enable
          it.
        </p>
      </div>
    )
  }

  const passkeySummary =
    passkeyList.length === 0
      ? 'None added'
      : `${passkeyList.length} added · ${lastPasskeyUseLabel ? `last used ${lastPasskeyUseLabel}` : 'not used yet'}`

  return (
    <>
      <div className="settings-line">
        <div className="settings-line-head">
          <div className="flex items-center gap-2">
            <h3 className="settings-line-label">Multi-factor authentication</h3>
            {!isLoading && (
              <span
                className={isOn ? BADGE_BASE_CLASS : `${BADGE_BASE_CLASS} border`}
                style={isOn ? ON_BADGE_STYLE : OFF_BADGE_STYLE}
              >
                {isOn ? 'On' : 'Off'}
              </span>
            )}
          </div>
          <p className="settings-line-detail">
            Protect sign-in with an authenticator app or a passkey, backed by one-time recovery codes.
          </p>
        </div>
        {isLoading ? (
          <span />
        ) : (
          <dl className="settings-facts">
            <div>
              <dt>Authenticator app</dt>
              <dd>{totpOn ? 'On' : 'Off'}</dd>
            </div>
            <div>
              <dt>Passkeys</dt>
              <dd>{passkeySummary}</dd>
            </div>
          </dl>
        )}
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
