import { expect, test, type Page } from '@playwright/test'

import { ICON_ALIGNMENT_TOLERANCE_PX, ICON_LABEL_GAP_PX, measureIconBesideText } from '../support/iconBesideText'
import { AT_EVERY_SIZE } from '../support/sizes'
import { API_BASE_URL, BASE_URL } from '../support/target'

// Runs at every size, since the sign-in button is as wide as the page's column at a phone width and fixed at a
// desktop width, and the globe's measure must hold in both

// No identity provider runs beside the suite, so the provider list is mocked as the provider sign-up spec mocks it
const CORS = { 'access-control-allow-origin': new URL(BASE_URL).origin, 'access-control-allow-credentials': 'true' }

async function offerProvider(page: Page, display_name: string) {
  await page.route(`${API_BASE_URL}/auth/oidc/providers`, (route) =>
    route.fulfill({ status: 200, headers: CORS, json: { providers: [{ slug: 'example', display_name }] } }),
  )
}

// The globe is drawn smaller than its box and the mark's box sat 8px from the text, so the drawn globe stood
// about 8.7px from the first letter and 0.5px under the middle of the capitals. A provider with a logo the app
// ships draws an image the size of its box, so its distance and centring are measured from the image
// Position does not change with the theme, so one theme is measured
for (const [kind, name] of [
  ['a globe', 'Example'],
  ['a shipped logo', 'Authentik'],
] as const) {
  test(`draws ${kind} 8px from the sign-in button's text, centred on the capitals`, AT_EVERY_SIZE, async ({ page }) => {
    await offerProvider(page, name)
    await page.goto('/login')

    const button = page.getByRole('button', { name: `Continue with ${name}` })
    await expect(button).toBeVisible()

    // A logo is an image, and the app waits until it has loaded before it draws it
    const mark = button.locator(kind === 'a globe' ? 'svg' : 'img').first()
    await expect(mark).toBeVisible()
    if (kind === 'a shipped logo') {
      await expect.poll(() => mark.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
    }

    const { gap, offCentre } = await measureIconBesideText(
      mark,
      button.locator('span').filter({ hasText: 'Continue with' }).first(),
      'before',
    )
    expect(Math.abs(gap - ICON_LABEL_GAP_PX), `gap ${gap}`).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
    expect(Math.abs(offCentre), `off centre ${offCentre}`).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
  })
}

// The passkey button above the provider buttons draws its key the same distance from its text
test("draws the passkey button's key 8px from its text, centred on the capitals", AT_EVERY_SIZE, async ({ page }) => {
  await page.goto('/login')

  const button = page.getByRole('button', { name: 'Sign in with a passkey' })
  await expect(button).toBeVisible()

  const { gap, offCentre } = await measureIconBesideText(
    button.locator('svg').first(),
    button.locator('span').filter({ hasText: 'Sign in with a passkey' }).first(),
    'before',
  )
  expect(Math.abs(gap - ICON_LABEL_GAP_PX), `gap ${gap}`).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
  expect(Math.abs(offCentre), `off centre ${offCentre}`).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
})
