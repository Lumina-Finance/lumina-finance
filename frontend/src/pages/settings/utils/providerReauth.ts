import type { OidcLinkedIdentity, OidcProvider } from '@/api/oidc'

/**
 * Returns the linked identities a passwordless account can re-confirm with: those whose provider the
 * server still offers, since a removed provider's link stays listed but can no longer sign anyone in
 */
export function reauthProviders(identities: OidcLinkedIdentity[], offered: OidcProvider[]): OidcLinkedIdentity[] {
  const offeredSlugs = new Set(offered.map((provider) => provider.slug))
  return identities.filter((identity) => offeredSlugs.has(identity.provider_slug))
}
