import type { OidcLinkedIdentity } from '@/api/oidc'
import { BuildProviderButton } from '@/components/BuildProviderButton'
import { IconLabel } from '@/components/IconLabel'
import { PendingLabel } from '@/components/loading/PendingLabel'
import { ProviderMark } from '@/components/ProviderMark'
import { SignInProviderButtons } from '@/slots/signInProviderButton'

interface ReauthProviderButtonsProps {
  providers: OidcLinkedIdentity[]
  busySlug: string | null
  onChoose: (slug: string) => void
}

/**
 * One button per linked provider an account can re-confirm with. A provider the build draws a button for
 * gets it, and every other provider the app's own, labelled with the provider's name
 */
export function ReauthProviderButtons({ providers, busySlug, onChoose }: ReauthProviderButtonsProps) {
  return (
    <div className="flex flex-col gap-2">
      {providers.map((identity) =>
        SignInProviderButtons?.draws(identity.provider_slug) ? (
          <BuildProviderButton
            key={identity.id}
            provider={{
              slug: identity.provider_slug,
              display_name: identity.provider_display_name,
              logo_url: identity.provider_logo_url,
            }}
            // A button drawn by the build may leave itself enabled, and one re-confirmation at a time is the app's rule
            onClick={() => busySlug === null && onChoose(identity.provider_slug)}
            isPending={busySlug === identity.provider_slug}
            isDisabled={busySlug !== null}
          />
        ) : (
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
        ),
      )}
    </div>
  )
}
