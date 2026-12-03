/**
 * Guards the note on a sign-in provider's row that says the server no longer offers it. It once shared the
 * email's single truncated line, so at phone width the line ended after the email and the note never showed
 */
import { expect, test } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: it sets the phone width it checks itself with page.setViewportSize

const PHONE = { width: 390, height: 844 }

// A 60-character address, longer than the row's text column at phone width
const LONG_EMAIL = `${'a-very-long-address-for-testing-purposes'.padEnd(48, '-')}@example.com`

/** A provider the account has linked, as the identities endpoint returns it */
function linked(slug: string, displayName: string, email: string) {
  return {
    id: `${slug}-identity`,
    provider_slug: slug,
    provider_display_name: displayName,
    provider_logo_url: null,
    email,
    created_at: '2026-01-05T09:00:00Z',
    last_login_at: null,
  }
}

test('shows the no longer offered note in full on a phone, whatever the email', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)

  // No provider is configured on the test server, so the two reads that list them are answered here. The
  // offered list is empty, so every linked provider is one the server no longer offers
  await page.route(`${API_BASE_URL}/auth/oidc/providers`, (route) => route.fulfill({ json: { providers: [] } }))
  await page.route(`${API_BASE_URL}/auth/oidc/identities`, (route) =>
    route.fulfill({
      json: {
        identities: [
          linked('alpha', 'Alpha ID', 'someone@example.com'),
          linked('beta', 'Beta ID', 'a@b.co'),
          linked('gamma', 'Gamma ID', LONG_EMAIL),
        ],
        has_password: true,
        profile_deletion_wait_seconds: 0,
      },
    }),
  )

  await page.setViewportSize(PHONE)
  await openPage(page, '/settings#security')

  const rows = page.locator('#security').getByRole('listitem').filter({ hasText: 'Linked' })
  await expect(rows).toHaveCount(3)
  for (const [index, name] of ['Alpha ID', 'Beta ID', 'Gamma ID'].entries()) {
    const note = rows.nth(index).getByText('No longer offered by this server')
    await expect(note, `${name}'s note`).toBeVisible()
    // Cut off text still reads as visible to Playwright, so the note's own width is compared with its text's
    const isCutOff = await note.evaluate((element) => element.scrollWidth > element.clientWidth)
    expect(isCutOff, `${name}'s note is cut off`).toBe(false)
  }
})
