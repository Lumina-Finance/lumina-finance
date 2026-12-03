import type { Page } from '@playwright/test'

import { API_BASE_URL } from './target'

/**
 * Answers the account's linked providers as an account that signs in without a password has them, and
 * the providers the server offers. Settings re-confirms a passwordless account only through a linked
 * provider the server still offers, so each linked provider is offered unless named in `notOffered`
 */
export async function stubLinkedProviders(page: Page, providers: string[], notOffered: string[] = []) {
  await page.route(`${API_BASE_URL}/auth/oidc/identities`, (route) =>
    route.fulfill({
      json: {
        has_password: false,
        identities: providers.map((slug) => ({
          id: `identity-${slug}`,
          provider_slug: slug,
          provider_display_name: slug,
          email: 'someone@example.com',
          created_at: new Date().toISOString(),
          last_login_at: null,
        })),
      },
    }),
  )
  await page.route(`${API_BASE_URL}/auth/oidc/providers`, (route) =>
    route.fulfill({
      json: {
        providers: providers
          .filter((slug) => !notOffered.includes(slug))
          .map((slug) => ({ slug, display_name: slug, logo_url: null })),
      },
    }),
  )
}
