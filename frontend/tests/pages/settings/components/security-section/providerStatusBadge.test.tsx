/**
 * Guards the badge beside a linked sign-in provider's name: a provider the server no longer offers shows
 * "Deprecated" in place of "Linked", with the full reason kept for a screen reader. The hover tooltip is
 * checked in the browser, by provider-reauth-chooser.spec.ts
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ProviderStatusBadge } from '@/pages/settings/components/security-section/ProviderStatusBadge'
import { deprecatedReason } from '@/pages/settings/components/security-section/providerStatus'

function render(offered: boolean): string {
  return renderToStaticMarkup(<ProviderStatusBadge displayName="Acme ID" offered={offered} blinks={false} />)
}

describe('ProviderStatusBadge', () => {
  it('shows Linked for a provider the server still offers', () => {
    const markup = render(true)
    expect(markup).toContain('Linked')
    expect(markup).not.toContain('Deprecated')
  })

  it('shows Deprecated in place of Linked once the server no longer offers the provider', () => {
    const markup = render(false)
    expect(markup).toContain('Deprecated')
    expect(markup).not.toContain('Linked')
  })

  it('keeps the full reason in the Deprecated badge for a screen reader', () => {
    expect(render(false)).toContain(deprecatedReason('Acme ID').replace("'", '&#x27;'))
  })
})
