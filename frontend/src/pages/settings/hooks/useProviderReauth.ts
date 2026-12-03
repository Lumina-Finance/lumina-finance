import { useState } from 'react'
import { beginOidcReauth, useOidcIdentities, useOidcProviders } from '@/api/oidc'
import { useAuth } from '@/hooks/useAuth'
import { reauthProviders } from '@/pages/settings/utils/providerReauth'
import { markOidcIntent, type OidcReauthAction } from '@/utils/oidcIntent'
import { withMinDelay } from '@/utils/timing'

/**
 * Drives the reauth step-up a passwordless account uses before a sensitive provider action
 *
 * The account proves it is still them by re-authenticating with a provider it already has linked and the
 * server still offers. With one such provider it goes straight there, with several it opens a chooser.
 * The pending action rides along in the intent so the callback resumes it after the reauth arms the
 * step-up proof
 */
export function useProviderReauth() {
  const { user } = useAuth()
  const identities = useOidcIdentities()
  const providers = useOidcProviders()
  const linkedProviders = reauthProviders(identities.data?.identities ?? [], providers.data ?? [])

  // Until both lists have arrived, an empty list says nothing about the account. For an account with no
  // password, the controls stay held off with no reason while the offered providers load or have failed, and
  // none says that no provider is linked
  const isReady = identities.data !== undefined && providers.data !== undefined

  // The action to resume, held while the provider chooser is open for an account with several providers
  const [chooserAction, setChooserAction] = useState<OidcReauthAction | null>(null)
  const [busySlug, setBusySlug] = useState<string | null>(null)

  /** Mark the pending action and leave for the provider, which returns to finish the reauth */
  const reauthWith = async (slug: string, action: OidcReauthAction) => {
    setBusySlug(slug)
    try {
      // Without the flag the return would read as a link the server refuses, so the trip never starts
      if (!user || !markOidcIntent({ flow: 'reauth', action, userId: user.id }))
        throw new Error('Session storage is unavailable')
      const { authorization_url } = await withMinDelay(() => beginOidcReauth(slug))
      window.location.assign(authorization_url)
    } catch {
      setBusySlug(null)
      setChooserAction(null)
    }
  }

  /** Begin a reauth for the given action, choosing the provider directly when only one is linked */
  const start = (action: OidcReauthAction) => {
    if (linkedProviders.length === 1) {
      void reauthWith(linkedProviders[0].provider_slug, action)
    } else if (linkedProviders.length > 1) {
      setChooserAction(action)
    }
  }

  const chooseProvider = (slug: string) => {
    if (chooserAction) void reauthWith(slug, chooserAction)
  }

  return {
    start,
    linkedProviders,
    isReady,
    /** How many linked providers can confirm the account, null while that isn't known */
    linkedProviderCount: isReady ? linkedProviders.length : null,
    chooserOpen: chooserAction !== null,
    closeChooser: () => setChooserAction(null),
    chooseProvider,
    busySlug,
  }
}
