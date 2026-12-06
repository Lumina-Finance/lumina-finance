import { ShieldCheck } from 'lucide-react'
import type { OidcLinkedIdentity } from '@/api/oidc'
import { IconLabel } from '@/components/IconLabel'
import { PendingLabel } from '@/components/loading/PendingLabel'
import { ProviderMark } from '@/components/ProviderMark'
import { ModalContentFooter, ModalContentPanel } from '@/components/modal/ContentPanel'
import { MODAL_TITLE_CLASS_NAME } from '@/components/modal/Rail'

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
        <div className="flex flex-col gap-2">
          {providers.map((identity) => (
            <button
              key={identity.id}
              type="button"
              className={`app-secondary-button flex items-center ${
                busySlug === identity.provider_slug ? 'app-primary-button-loading' : ''
              }`}
              disabled={busySlug !== null}
              onClick={() => onChoose(identity.provider_slug)}
            >
              <PendingLabel
                pending={busySlug === identity.provider_slug}
                name={identity.provider_display_name}
                className="min-w-0"
              >
                <IconLabel className="min-w-0">
                  <ProviderMark name={identity.provider_display_name} logoUrl={identity.provider_logo_url} />
                  {/* A long provider name ends in an ellipsis rather than pushing the mark out of the button */}
                  <span className="min-w-0 truncate" title={identity.provider_display_name}>
                    {identity.provider_display_name}
                  </span>
                </IconLabel>
              </PendingLabel>
            </button>
          ))}
        </div>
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
