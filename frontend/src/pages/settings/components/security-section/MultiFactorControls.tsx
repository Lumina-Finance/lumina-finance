import { ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { usePasskeys } from '@/api/passkeys'
import { useTotpStatus } from '@/api/two-factor'
import { useRelativeTime } from '@/hooks/useRelativeTime'
import { MultiFactorModal } from '@/pages/settings/components/security-section/MultiFactorModal'
import { SettingsSummaryRow } from '@/pages/settings/components/security-section/SummaryRow'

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
  // Without both answers the row can't say whether it is on
  const isUnknown = !isLoading && (status.data === undefined || passkeys.data === undefined)
  const totpOn = status.data?.totp_enabled ?? false
  const passkeyList = passkeys.data ?? []
  const isOn = totpOn || passkeyList.length > 0
  const lastPasskeyUse = passkeyList.reduce<string | null>(
    (latest, passkey) =>
      passkey.last_used_at !== null && (latest === null || passkey.last_used_at > latest)
        ? passkey.last_used_at
        : latest,
    null,
  )
  const lastPasskeyUseLabel = useRelativeTime(lastPasskeyUse)

  if (!hasPassword) {
    return (
      <SettingsSummaryRow
        icon={<ShieldCheck size={16} />}
        title="Multi-factor authentication"
        detail="Your sign-in provider confirms it's you. Please set a password to add a second step here."
      />
    )
  }

  const passkeySummary =
    passkeyList.length === 0
      ? 'no passkeys'
      : `${passkeyList.length} ${passkeyList.length === 1 ? 'passkey' : 'passkeys'}, ${
          lastPasskeyUseLabel ? `last used ${lastPasskeyUseLabel}` : 'not used yet'
        }`

  return (
    <>
      <SettingsSummaryRow
        icon={<ShieldCheck size={16} />}
        title={
          <span className="flex items-center gap-2">
            Multi-factor authentication
            {!isLoading && !isUnknown && (
              <span
                className={isOn ? BADGE_BASE_CLASS : `${BADGE_BASE_CLASS} border`}
                style={isOn ? ON_BADGE_STYLE : OFF_BADGE_STYLE}
              >
                {isOn ? 'On' : 'Off'}
              </span>
            )}
          </span>
        }
        detail={
          isLoading
            ? 'Checking…'
            : isUnknown
              ? 'Could not load your sign-in methods. Please reload the page.'
              : `Authenticator app ${totpOn ? 'on' : 'off'} · ${passkeySummary}`
        }
        action={
          <button
            type="button"
            onClick={() => setIsModalOpen(true)}
            disabled={isLoading}
            className="app-secondary-button shrink-0"
          >
            Manage
          </button>
        }
      />

      <MultiFactorModal open={isModalOpen} onClose={() => setIsModalOpen(false)} />
    </>
  )
}
