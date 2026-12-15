import { DisabledReasonButton } from '@/components/tooltips/DisabledReasonButton'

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
      {/* The panel's line says what the section does, so the heading stands alone */}
      <div className="app-section-header">
        <h2 className="app-section-title">Delete profile</h2>
      </div>
      {/* Drawn like the other settings, a line of text beside its button, with no red panel behind it. The
          red outline of the button alone marks it as the one that deletes, so the section doesn't pull
          the eye away from the settings above it */}
      <div className="settings-card">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm" style={{ color: 'var(--app-text-muted)' }}>
            This will permanently delete all your data and is irrevocable.
          </p>
          <DisabledReasonButton
            className="app-danger-button app-danger-button-quiet shrink-0 self-start sm:self-auto"
            disabledReason={blockedReason}
            disabled={busy || isWaitingForProviders}
            aria-busy={busy}
            onClick={onDelete}
          >
            {leaving ? 'Re-confirming your identity' : resuming ? 'Deleting profile' : 'Delete profile'}
          </DisabledReasonButton>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-sm" style={{ color: 'var(--app-negative)' }}>
            {error}
          </p>
        )}
      </div>
    </section>
  )
}
