import { expect, test } from '@playwright/test'

import { createAccount, signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the field and the save are the same at every size

test('changes the base currency in Settings and shows the totals in it without a reload', async ({ page, request }) => {
  const user = await signUpUser(request, { baseCurrency: 'CAD' })

  // The account's own currency becomes the base currency, so the total needs no exchange rate once it is
  await createAccount(request, user, { name: 'US checking', currency: 'USD', startingBalance: 100_000 })

  await logInViaApi(page, user)
  await openPage(page, '/accounts')
  await expect(page.getByRole('status', { name: 'Loading net worth value' })).toBeHidden()
  const netWorth = page.getByTestId('net-worth')
  await expect(netWorth).toBeVisible()
  await expect(netWorth).not.toContainText('US$')

  await page.getByRole('link', { name: 'Settings' }).first().click()
  const profile = page.locator('section#profile')
  const currency = profile.getByRole('combobox', { name: 'Base currency', exact: true })
  await expect(currency).toBeEnabled()
  await currency.click()
  await page.getByRole('option', { name: /^USD/ }).click()

  const saved = page.waitForResponse(
    (response) => response.url() === `${API_BASE_URL}/me` && response.request().method() === 'PATCH',
  )
  await profile.getByRole('button', { name: 'Save', exact: true }).click()
  const response = await saved
  expect(response.ok()).toBe(true)
  expect(response.request().postDataJSON()).toEqual({ base_currency: 'USD' })

  // Moving within the app, not reloading, so the totals come from what the save refreshed
  await page.getByRole('link', { name: 'Accounts' }).first().click()
  await expect(netWorth).toHaveText('US$1,000.00')
})

test('shows the reason on the Base currency field when the server refuses the change', async ({ page, request }) => {
  const refusal = "This change wasn't saved. Your data is read-only"
  const user = await signUpUser(request, { baseCurrency: 'CAD' })
  await logInViaApi(page, user)

  // Data that turns read-only after the page loaded leaves the field open, and the server then refuses the save
  await page.route(`${API_BASE_URL}/me`, (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 403, json: { detail: refusal } })
      : route.fallback(),
  )
  await openPage(page, '/settings')

  const profile = page.locator('section#profile')
  const currency = profile.getByRole('combobox', { name: 'Base currency', exact: true })
  const reason = page.locator('#profile-base-currency-error')
  await expect(reason).toHaveCount(0)
  await currency.click()
  await page.getByRole('option', { name: /^USD/ }).click()
  await profile.getByRole('button', { name: 'Save', exact: true }).click()

  await expect(reason).toHaveText(refusal)
  await expect(currency).toHaveAttribute('aria-invalid', 'true')
  await expect(currency).toContainText('USD')

  // Said once, on the field, and not again beside Save
  await expect(page.getByText(refusal, { exact: true })).toHaveCount(1)
})
