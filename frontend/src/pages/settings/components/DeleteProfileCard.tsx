import { Trash2 } from 'lucide-react'
import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'
import { SettingsSummaryRow } from '@/pages/settings/components/security-section/SummaryRow'

type DeleteProfileCardProps = {
  onDelete: () => void
  /** Why the deletion can't start, such as an account with no way to confirm it's them */
  blockedReason?: string
  /** True while the providers that can confirm the account are loading or failed to load: the button stays disabled, with no reason */
  isWaitingForProviders?: boolean
  /** True while the browser leaves for a sign-in provider to confirm it's the user */
  leaving: boolean
  /** True while the deletion a provider sign-in resumed is on its way to the server */
  resuming: boolean
  /** What went wrong finishing a deletion after a provider sign-in */
  error: string | null
}

/**
 * The Delete profile section, last in the Account group below every other section of it. It sits
 * apart from every editable field, so a stray press while editing can't reach it, and its button
 * stays quiet until the pointer or keyboard focus reaches it
 */
export function DeleteProfileCard({
  onDelete,
  blockedReason,
  isWaitingForProviders = false,
  leaving,
  resuming,
  error,
}: DeleteProfileCardProps) {
  const busy = leaving || resuming
  return (
    <section id="delete-profile">
      {/* The last row of the Security list, drawn like the rows above it so it belongs to them. Its red outline
          button alone marks it as the one that deletes */}
      <div className="settings-summary">
        <SettingsSummaryRow
          icon={<Trash2 size={16} />}
          title="Delete profile"
          detail="Permanently deletes your profile and all your data. This can't be undone."
          action={
            <DisabledReasonButton
              className="app-danger-button app-danger-button-quiet shrink-0"
              disabledReason={blockedReason}
              disabled={busy || isWaitingForProviders}
              aria-busy={busy}
              onClick={onDelete}
            >
              {leaving ? 'Re-confirming your identity' : resuming ? 'Deleting profile' : 'Delete profile'}
            </DisabledReasonButton>
          }
        />
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm" style={{ color: 'var(--app-negative)' }}>
          {error}
        </p>
      )}
    </section>
  )
}
