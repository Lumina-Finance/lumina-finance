import { expect, test } from '@playwright/test'

import { asUser, signUpUser } from '../support/api'
import { addPasskeyAuthenticator, logInViaApi, openPage } from '../support/app'
import { claimSetupToken, createSampleBridgeScenario } from '../support/bankSync'
import { NEEDS_BANK_SYNC } from '../support/bankSyncServer'
import { API_BASE_URL } from '../support/target'
import { nextTotp } from '../support/totp'

// Runs on desktop only: what the section says and holds back is the same at every width

// Bank sync is open only to an account with an authenticator app or a passkey, or one that signs in through a
// provider alone. The server refuses every bank request of any other account. Settings then shows a notice
// and holds adding a connection back, and removing the last second factor of an account with connections is refused

const NOTICE = 'Bank sync needs two-factor sign-in. Please add an authenticator app or a passkey first.'
const ADD_REASON = 'Please set up two-factor sign-in to use bank sync.'
const REMOVAL_REFUSED =
  'Bank sync needs two-factor sign-in. Please add another authenticator app or passkey, or disconnect your bank connections, before removing this one'

test('tells a password-only user to set up two-factor sign-in, holds Add a connection back and links to Security', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings#bank-connections')
  const section = page.locator('#bank-connections')
  await expect(section.getByRole('status', { name: 'Loading bank connections' })).toHaveCount(0)

  await expect(section.getByText(NOTICE)).toBeVisible()
  const add = section.getByRole('button', { name: 'Add a connection' })
  await expect(add).toHaveAttribute('aria-disabled', 'true')
  await expect(add).toHaveAccessibleDescription(ADD_REASON)
  // Forced, since Playwright waits for a control marked unavailable to become available before pressing it
  await add.click({ force: true })
  await add.press('Enter')

  await section.getByRole('link', { name: 'Set up two-factor sign-in' }).click()
  await expect(page).toHaveURL(/\/settings#security$/)
  await expect(page.locator('#security').getByRole('button', { name: 'Manage' })).toBeVisible()
  // The link has landed, so a connection dialogue opened by either press would show by now
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('lifts the hold as soon as a passkey is added, with no reload', NEEDS_BANK_SYNC, async ({ page, request }) => {
  await addPasskeyAuthenticator(page)
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')
  const section = page.locator('#bank-connections')
  await expect(section.getByText(NOTICE)).toBeVisible()

  await page.locator('#security').getByRole('button', { name: 'Manage', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Multi-factor authentication' })
  await dialog.getByRole('button', { name: 'Add passkey' }).click()
  await dialog.getByLabel('New passkey name').fill('Laptop')
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  const stepUp = page.getByRole('dialog', { name: 'Add a passkey' })
  await stepUp.getByLabel('Current password').fill(user.password)
  await stepUp.getByRole('button', { name: 'Add passkey' }).click()
  await page.getByLabel("I've saved my new recovery codes").check()
  await page.getByLabel(/I understand that losing my recovery codes/).check()
  await page.getByRole('button', { name: 'Done' }).last().click()
  await expect(dialog.getByText('Laptop')).toBeVisible()
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(dialog).toHaveCount(0)

  await expect(section.getByText(NOTICE)).toHaveCount(0)
  await expect(section.getByRole('button', { name: 'Add a connection' })).not.toHaveAttribute('aria-disabled', 'true')
})

test('refuses turning off the authenticator while a bank connection relies on it, leaving it on', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  const scenario = await createSampleBridgeScenario(request)
  // Connecting gives the user the authenticator the connection needs
  await claimSetupToken(request, user, scenario.setupToken)
  await logInViaApi(page, user)
  await openPage(page, '/settings#security')
  await page.locator('#security').getByRole('button', { name: 'Manage' }).click()
  await page.getByRole('button', { name: 'Disable' }).click()
  const turnOff = page.getByRole('dialog', { name: 'Turn off two-factor authentication' })
  await turnOff.getByLabel('Current password').fill(user.password)
  await turnOff.getByRole('button', { name: 'Continue' }).click()
  await turnOff.getByLabel('One-time code').pressSequentially(await nextTotp(user.totpSecret!))
  await turnOff.getByRole('button', { name: 'Turn off' }).click()

  await expect(turnOff.getByRole('alert')).toHaveText(REMOVAL_REFUSED)
  const status = await request.get(`${API_BASE_URL}/auth/2fa/status`, { headers: asUser(user) })
  expect(status.status()).toBe(200)
  expect(await status.json()).toMatchObject({ totp_enabled: true })
})
