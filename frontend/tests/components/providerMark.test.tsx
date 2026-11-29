/**
 * Covers the mark drawn for a sign-in provider
 *
 * These tests catch a logo the server holds that is not drawn, one drawn with alt text that a screen
 * reader would read beside the provider's own name, and a provider without a logo that shows a broken image
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ProviderMark } from '@/components/ProviderMark'

const LOGO_URL = '/auth/oidc/providers/example/logo?v=0123456789abcdef'

describe('the provider mark', () => {
  it('draws the logo the server holds from the app server, with empty alt text', () => {
    const markup = renderToStaticMarkup(<ProviderMark name="Example" logoUrl={LOGO_URL} />)

    expect(markup).toContain('<img')
    expect(markup).toContain(`${LOGO_URL}"`)
    expect(markup).toContain('alt=""')
  })

  it('draws the globe for a provider with no logo and no shipped one', () => {
    const markup = renderToStaticMarkup(<ProviderMark name="Example" logoUrl={null} />)

    expect(markup).not.toContain('<img')
    expect(markup).toContain('<svg')
  })
})
