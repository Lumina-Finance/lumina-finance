import type { OidcLinkedIdentity, OidcProvider } from '@/api/oidc'
import type { SignInProviderButtonProps, SignInProviderButtonSlot } from '@/slots/signInProviderButton'

/**
 * A slot whose buttons are marked `data-build-button` and report each draw into `drawn`. It claims the
 * given slugs and leaves every other provider to the app's own button
 */
export function drawing(drawn: SignInProviderButtonProps[], ...slugs: string[]): SignInProviderButtonSlot {
  return {
    draws: (slug) => slugs.includes(slug),
    Button: (props) => {
      drawn.push(props)
      return (
        <button type="button" data-build-button={props.provider.slug}>
          {props.provider.display_name}
        </button>
      )
    },
  }
}

/** The slugs of the build's buttons in the order a markup holds them */
export function buildButtonSlugs(markup: string) {
  return [...markup.matchAll(/data-build-button="([^"]+)"/g)].map((match) => match[1])
}

/** Each provider gets its own logo address, so a button handed the wrong one fails a test */
export function offeredProvider(slug: string, displayName: string): OidcProvider {
  return {
    slug,
    display_name: displayName,
    logo_url: `/logos/${slug}`,
  }
}

export function linkedIdentity(slug: string, displayName: string): OidcLinkedIdentity {
  return {
    id: `identity-${slug}`,
    provider_slug: slug,
    provider_display_name: displayName,
    provider_logo_url: `/logos/${slug}`,
    email: 'a@example.com',
    created_at: '2026-01-01T00:00:00Z',
    last_login_at: null,
  }
}
