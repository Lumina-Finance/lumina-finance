/**
 * Guards a session renewal the app refuses for the account: the app signs out to the sign-in screen,
 * shows the refusal's sentence there, and does not try to renew again
 */
import { expect, test } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the sign-in screen shows the sentence the same way at every size

const PAUSED = 'This account is paused. Please try again later.'

test('a refused renewal signs out to the sign-in screen with its sentence and asks no more', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/')

  // The suite's server installs no sign-in check, so the refusal is answered here
  let renewals = 0
  await page.route(`${API_BASE_URL}/auth/refresh`, (route) => {
    renewals += 1
    return route.fulfill({ status: 403, json: { detail: PAUSED } })
  })

  await page.reload()

  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByText(PAUSED)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeEnabled()
  expect(renewals).toBe(1)
})
