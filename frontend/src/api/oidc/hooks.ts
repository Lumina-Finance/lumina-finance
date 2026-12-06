import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { invalidateBankSyncSignInHold } from '@/api/cache/invalidation'
import { oidcKeys } from '@/api/cache/queryKeys'
import { fetchOidcIdentities, fetchOidcProviders } from '@/api/oidc/requests'

// Never fresh, so every page that lists the providers asks the server again rather than trusting the
// persisted cache
const OIDC_PROVIDERS_STALE_MS = 0

/**
 * Reads the enabled sign-in providers
 *
 * The query cache persists across visits, and the list follows server configuration, so it is
 * always refetched on mount. The sign-up link page waits on `isFetchedAfterMount`, so a list a
 * signed-in browser saved from its settings must not count as fresh
 */
export function useOidcProviders() {
  return useQuery({
    queryKey: oidcKeys.providers(),
    queryFn: ({ signal }) => fetchOidcProviders(signal),
    staleTime: OIDC_PROVIDERS_STALE_MS,
  })
}

/**
 * Reads the account's linked providers for the security settings
 */
export function useOidcIdentities() {
  return useQuery({
    queryKey: oidcKeys.identities(),
    queryFn: ({ signal }) => fetchOidcIdentities(signal),
  })
}

/**
 * Invalidates the cached linked-identity list so the next read refetches it, with bank sync's hold for
 * two-factor sign-in, since a link, an unlink and a first password each move it
 */
export function useRefreshOidcIdentities() {
  const queryClient = useQueryClient()
  return useCallback(() => {
    invalidateBankSyncSignInHold(queryClient)
    return queryClient.invalidateQueries({ queryKey: oidcKeys.identities() })
  }, [queryClient])
}
