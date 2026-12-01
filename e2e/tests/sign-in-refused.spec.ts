/**
 * Guards a session renewal the app refuses for the account: the app signs out to the sign-in screen,
 * shows the refusal's sentence there once, and does not try to renew again
 */
import { expect, test } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logIn } from '../support/app'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the sign-in screen shows the sentence the same way at every size

const PAUSED = 'This account is paused. Please try again later.'

test('a refused renewal signs out to the sign-in screen with its sentence and asks no more', async ({ page, request }) => {
  const user = await signUpUser(request)
  // Signs in through the form, so the app alone keeps the flag saying a session may exist
  await logIn(page, user)

  // The suite's server installs no sign-in check, so the refusal is answered here
  let renewals = 0
  await page.route(`${API_BASE_URL}/auth/refresh`, (route) => {
    renewals += 1
    return route.fulfill({ status: 403, json: { detail: PAUSED } })
  })
  const logInButton = page.getByRole('button', { name: 'Log in', exact: true })

  await test.step('a reload renews once, is refused, and lands on the sign-in screen with the sentence', async () => {
    await page.reload()

    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByText(PAUSED)).toBeVisible()
    await expect(logInButton).toBeEnabled()
    expect(renewals).toBe(1)
  })

  await test.step('leaving for the sign-up form and coming back clears the sentence without a reload', async () => {
    await page.getByRole('button', { name: 'Sign up', exact: true }).click()
    await expect(page).toHaveURL(/\/signup$/)
    await page.getByRole('button', { name: 'Log in', exact: true }).click()

    await expect(page).toHaveURL(/\/login$/)
    await expect(logInButton).toBeEnabled()
    await expect(page.getByText(PAUSED)).toHaveCount(0)
  })

  await test.step('opening the app again asks no more', async () => {
    // A full load renews whenever the app still thinks a session may exist, so the load is the fence
    await page.goto('/')

    await expect(page).toHaveURL(/\/login$/)
    await expect(logInButton).toBeEnabled()
    await expect(page.getByText(PAUSED)).toHaveCount(0)
    expect(renewals).toBe(1)
  })
})
