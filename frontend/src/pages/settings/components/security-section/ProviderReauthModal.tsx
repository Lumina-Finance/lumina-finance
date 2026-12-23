import { ShieldCheck } from 'lucide-react'
import type { OidcLinkedIdentity } from '@/api/oidc'
import { ModalContentFooter, ModalContentPanel } from '@/components/modal/ContentPanel'
import { MODAL_TITLE_CLASS_NAME } from '@/components/modal/Rail'
import { ReauthProviderButtons } from '@/pages/settings/components/security-section/ReauthProviderButtons'

interface ProviderReauthModalProps {
  open: boolean
  providers: OidcLinkedIdentity[]
  busySlug: string | null
  onChoose: (slug: string) => void
  onClose: () => void
}

/**
 * Lets a passwordless account pick which linked provider to re-confirm with before a sensitive action
 *
 * Only shown when several providers are linked, since a single one is chosen automatically
 */
export function ProviderReauthModal({ open, providers, busySlug, onChoose, onClose }: ProviderReauthModalProps) {
  return (
    <ModalContentPanel
      open={open}
      onClose={onClose}
      closeDisabled={busySlug !== null}
      titleId="provider-reauth-title"
      RailIcon={ShieldCheck}
      railLabel="Verify"
      phoneHeader
      closeAtEveryWidth
    >
      <div className="space-y-5">
        {/* Drawn as the step-up check is, since this chooser is that check for an account with no password,
            with the same room on the right for the close button beside the title on wide screens */}
        <div className="flex flex-col gap-1 max-[1049px]:gap-5">
          <div className="app-modal-phone-header min-[1050px]:pr-10">
            <p
              className="app-modal-phone-eyebrow mb-2 text-xs font-semibold uppercase"
              style={{ color: 'var(--app-accent)' }}
            >
              Verify
            </p>
            <h3 id="provider-reauth-title" className={MODAL_TITLE_CLASS_NAME}>
              Confirm it's you
            </h3>
          </div>
          <p className="text-sm" style={{ color: 'var(--app-text-muted)' }}>
            Choose a provider to re-confirm your identity before continuing.
          </p>
        </div>
        <ReauthProviderButtons providers={providers} busySlug={busySlug} onChoose={onChoose} />
      </div>
      {/* The provider buttons are this dialogue's actions, so its footer holds only the way out */}
      <ModalContentFooter>
        <div className="flex justify-center">
          <button type="button" className="app-secondary-button w-full" onClick={onClose} disabled={busySlug !== null}>
            Cancel
          </button>
        </div>
      </ModalContentFooter>
    </ModalContentPanel>
  )
}
