/**
 * Guards the providers a passwordless account is offered to re-confirm with, so a link whose provider
 * the server no longer offers is never a choice that then fails
 */
import { expect, it } from 'vitest'
import type { OidcLinkedIdentity, OidcProvider } from '@/api/oidc'
import { reauthProviders } from '@/pages/settings/utils/providerReauth'

function linked(slug: string): OidcLinkedIdentity {
  return {
    id: `${slug}-identity`,
    provider_slug: slug,
    provider_display_name: slug,
    provider_logo_url: null,
    email: 'person@example.com',
    created_at: '2026-01-01T00:00:00Z',
    last_login_at: null,
  }
}

function offered(slug: string): OidcProvider {
  return { slug, display_name: slug, logo_url: null }
}

it('offers only the linked providers the server still offers', () => {
  const identities = [linked('removed'), linked('working')]

  expect(
    reauthProviders(identities, [offered('working'), offered('unlinked')]).map((identity) => identity.provider_slug),
  ).toEqual(['working'])
})

it('offers every linked provider again once the server offers them all', () => {
  const identities = [linked('removed'), linked('working')]

  expect(reauthProviders(identities, [offered('working'), offered('removed')])).toEqual(identities)
})
