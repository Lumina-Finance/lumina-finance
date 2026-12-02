/**
 * Guards a session renewal the app refuses for the account: the app signs out to the sign-in screen,
 * shows the refusal's sentence there until the person tries again or switches forms, and does not try
 * to renew again
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logIn } from '../support/app'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the sign-in screen shows the sentence the same way at every size

const PAUSED = 'This account is paused. Please try again later.'

/**
 * Sign a new user in, refuse every renewal from then on and reload, so the app lands on the sign-in
 * screen with the sentence
 *
 * @returns How many renewals the app has asked for so far
 */
async function signOutThroughARefusedRenewal(page: Page, request: APIRequestContext): Promise<() => number> {
  const user = await signUpUser(request)
  // Signs in through the form, so the app alone keeps the flag saying a session may exist
  await logIn(page, user)

  // The suite's server installs no sign-in check, so the refusal is answered here
  let renewals = 0
  await page.route(`${API_BASE_URL}/auth/refresh`, (route) => {
    renewals += 1
    return route.fulfill({ status: 403, json: { detail: PAUSED } })
  })
  await page.reload()

  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByText(PAUSED)).toBeVisible()
  return () => renewals
}

test('a refused renewal signs out to the sign-in screen with its sentence and asks no more', async ({ page, request }) => {
  const renewals = await signOutThroughARefusedRenewal(page, request)
  const logInButton = page.getByRole('button', { name: 'Log in', exact: true })
  await expect(logInButton).toBeEnabled()
  expect(renewals()).toBe(1)

  await test.step('leaving for the sign-up form and coming back clears the sentence without a reload', async () => {
    await page.getByRole('button', { name: 'Sign up', exact: true }).click()
    await expect(page).toHaveURL(/\/signup$/)
    // The address changes a frame before the form does, and until then the only button named Log in is the
    // sign-in form's own submit. That button does not leave for the sign-in screen. The sign-up form's name field
    // is there only once the form has changed, and its link to sign-in with it
    await expect(page.getByRole('textbox', { name: 'First name' })).toBeVisible()
    await page.getByRole('button', { name: 'Log in', exact: true }).click()

    await expect(page).toHaveURL(/\/login$/)
    // Absence is read once the sign-in form is back, since the sign-up form never showed the sentence
    await expect(page.getByRole('button', { name: 'Forgot password?', exact: true })).toBeVisible()
    await expect(logInButton).toBeEnabled()
    await expect(page.getByText(PAUSED)).toHaveCount(0)
  })

  await test.step('opening the app again asks no more', async () => {
    // A full load renews whenever the app still thinks a session may exist, so the load is the fence
    await page.goto('/')

    await expect(page).toHaveURL(/\/login$/)
    await expect(logInButton).toBeEnabled()
    await expect(page.getByText(PAUSED)).toHaveCount(0)
    expect(renewals()).toBe(1)
  })
})

test('starting a passkey sign-in clears the sentence of a refused renewal', async ({ page, request }) => {
  await signOutThroughARefusedRenewal(page, request)
  // Left unanswered, so the passkey sign-in stays started and no answer of its own replaces the sentence
  const optionsUrl = `${API_BASE_URL}/auth/passkeys/authenticate/options`
  await page.route(optionsUrl, () => {})
  const started = page.waitForRequest(optionsUrl)

  await page.getByRole('button', { name: 'Sign in with a passkey' }).click()

  await started
  await expect(page.getByText(PAUSED)).toHaveCount(0)
})
