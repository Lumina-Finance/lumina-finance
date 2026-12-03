/**
 * Guards the footer of a short dialogue on a phone, where the dialogue fills the screen: the footer sits at
 * the bottom of the screen, never under the content with the rest of the screen empty
 */
import { expect, test } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { API_BASE_URL } from '../support/target'

test.use({ viewport: { width: 390, height: 844 } })

// The setup's last step holds its footer inside a step that eases between heights, a deeper nesting than
// the dialogues whose footer sits in the body or in a form
test('keeps the authenticator setup\'s recovery codes footer at the bottom of a phone screen', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')
  await page.locator('#security').getByRole('button', { name: 'Manage' }).click()
  await page.getByRole('button', { name: 'Enable' }).click()
  await page.getByRole('dialog').getByLabel('Current password').fill(user.password)
  await page.getByRole('button', { name: 'Continue' }).click()

  // Stands in for the server's code check, so the step is reached without a real authenticator. A short
  // list keeps the step shorter than the screen
  await page.route(`${API_BASE_URL}/auth/2fa/confirm`, (route) =>
    route.fulfill({ json: { recovery_codes: ['aaaa-bbbb-cccc-dddd-0000', 'aaaa-bbbb-cccc-dddd-1000'] } }))
  const setup = page.getByRole('dialog', { name: 'Set up two-factor authentication' })
  await expect(setup.getByRole('button', { name: 'Copy key' })).toBeVisible()
  await setup.getByLabel('One-time code').pressSequentially('123456')
  await setup.getByRole('button', { name: 'Confirm' }).click()

  // The dialogue takes its name from the step's title
  const footer = page.getByRole('dialog', { name: 'Save your recovery codes' }).locator('.app-modal-footer')
  await expect(footer).toBeVisible()
  // Measured to the inside of the dialogue's own bottom border, and polled while the step eases to its height
  await expect.poll(() => footer.evaluate((element) => {
    const panel = element.closest('[role="dialog"]')!
    const inside = panel.getBoundingClientRect().bottom - parseFloat(getComputedStyle(panel).borderBottomWidth)
    return inside - element.getBoundingClientRect().bottom
  })).toBeCloseTo(0, 0)
})
