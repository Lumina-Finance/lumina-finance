/**
 * Guards the email and password fields a row's button opens in Settings' Security list. They once shut under the
 * reader when a typed character was deleted again, hid an unsaved draft after a visit to another part of
 * Settings, and shut before Save showed that a new password was saved. Also guards a phone's return from a
 * sign-in provider. It once opened the list of settings in place of the section the reader left
 */
import { expect, test } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { stubLinkedProviders } from '../support/linkedProviders'
import { getSettingsEntry, getSettingsTab, openSecurityFields } from '../support/settings'
import { API_BASE_URL, BASE_URL } from '../support/target'

// Runs on desktop only: it sets the phone's width itself, and the fields behave the same at every size

test('keeps the fields open while what was typed is deleted again, and Discard closes them', async ({ page, request }) => {
  await logInViaApi(page, await signUpUser(request))
  await openPage(page, '/settings#security')
  const card = page.locator('#security')
  await openSecurityFields(card)

  for (const label of ['New password', 'Email']) {
    await test.step(label, async () => {
      const field = card.getByLabel(label, { exact: true })
      await field.press('End')
      await field.press('x')
      await expect(card.getByRole('button', { name: 'Discard', exact: true })).not.toHaveAttribute('aria-disabled', 'true')
      await field.press('Backspace')
      await expect(card.getByRole('button', { name: 'Discard', exact: true })).toHaveAttribute('aria-disabled', 'true')
      // Close comes back once nothing is changed, and pressing it is the only way the fields shut
      await expect(card.getByRole('button', { name: 'Close', exact: true })).toHaveCount(2)
      await expect(field).toBeFocused()
    })
  }

  await card.getByLabel('New password', { exact: true }).fill('half-typed')
  await card.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(card.getByLabel('New password', { exact: true })).toHaveCount(0)
  await expect(card.getByLabel('Email', { exact: true })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Change', exact: true })).toBeFocused()
})

test('shows an unsaved email with Save beside it after a visit to another group', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const card = page.locator('#security')
  await openSecurityFields(card, { password: false })
  await card.getByLabel('Email', { exact: true }).fill('unsaved@example.com')

  await getSettingsTab(page, 'Planning').click()
  await expect(card).toHaveCount(0)
  await getSettingsTab(page, 'Account').click()

  await expect(card.getByLabel('Email', { exact: true })).toHaveValue('unsaved@example.com')
  await expect(card.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
  // The row itself names the address the account still has
  await expect(card.getByText(user.email, { exact: true })).toBeVisible()
})

test('shows that a new password was saved before its fields close', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')
  const card = page.locator('#security')
  await card.getByRole('button', { name: 'Change', exact: true }).click()
  await card.getByLabel('Current password', { exact: true }).fill(user.password)
  const newPassword = `${user.password}-new1`
  await card.getByLabel('New password', { exact: true }).fill(newPassword)
  await card.getByLabel('Confirm new password', { exact: true }).fill(newPassword)
  await card.getByRole('button', { name: 'Save', exact: true }).click()

  await expect(card.getByRole('img', { name: 'Saved' })).toBeVisible()
  await expect(card.getByLabel('New password', { exact: true })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Change', exact: true })).toBeFocused()
})

test('returns a phone from the provider to the section it left, with the password window open', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const user = await signUpUser(request)
  await stubLinkedProviders(page, ['stub-provider'])
  // The provider's page is replaced by its return to the app
  await page.route(`${API_BASE_URL}/auth/oidc/reauth`, (route) => route.fulfill({
    json: { authorization_url: `${BASE_URL}/auth/oidc/callback?code=stub-code&state=stub-state` },
  }))
  await page.route(`${API_BASE_URL}/auth/oidc/reauth/callback`, (route) => route.fulfill({ status: 204 }))
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  await getSettingsEntry(page, 'Security').click()
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeFocused()

  await page.getByRole('button', { name: 'Set up a password' }).click()
  const dialogue = page.getByRole('dialog', { name: 'Set a password' })
  await dialogue.getByLabel('New password', { exact: true }).fill('half-typed')
  await dialogue.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialogue).toBeHidden()
  await expect(page.locator('#security')).toBeVisible()
})
