/**
 * Guards the sign-in provider row's second line: the note that the server no longer offers a linked
 * provider once shared the email's single truncated line, so on a phone only the email showed and the note
 * was cut off. Whether the note fits at phone width is checked in the browser, by provider-row-note.spec.ts
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { OidcLinkedIdentity } from '@/api/oidc'
import { ProviderRowDetail } from '@/pages/settings/components/security-section/ProviderRowDetail'

const NOTE = 'No longer offered by this server'

function createIdentity(email: string): OidcLinkedIdentity {
  return {
    id: 'identity-1',
    provider_slug: 'acme',
    provider_display_name: 'Acme ID',
    provider_logo_url: null,
    email,
    created_at: '2026-01-05T09:00:00Z',
    last_login_at: null,
  }
}

/** The text of each paragraph the row draws */
function paragraphs(identity: OidcLinkedIdentity | null, offered: boolean): string[] {
  const markup = renderToStaticMarkup(<ProviderRowDetail identity={identity} offered={offered} />)
  return Array.from(markup.matchAll(/<p[^>]*>(.*?)<\/p>/g), (match) => match[1])
}

describe('ProviderRowDetail', () => {
  it('puts the note on its own line below the email, so a long email cannot cut it off', () => {
    expect(paragraphs(createIdentity('someone@example.com'), false)).toEqual(['someone@example.com', NOTE])
  })

  it('shows only the email for a linked provider the server still offers', () => {
    expect(paragraphs(createIdentity('someone@example.com'), true)).toEqual(['someone@example.com'])
  })

  it('shows only that a provider is not linked when it has no identity', () => {
    expect(paragraphs(null, true)).toEqual(['Not linked'])
  })
})
