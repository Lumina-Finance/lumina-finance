import { expect, test } from '@playwright/test'

import { addDays, createAccount, signUpUser } from '../support/api'
import { logInViaApi, openModal, openPage, pinToday, typeDate } from '../support/app'
import { getAccountRow, MINUS } from '../support/selectors'

// Runs on desktop only: updating a value gives the same result at every size

/**
 * Guards updating what a property is worth. Such an account takes no spending or transfers, so its page
 * offers Update value in place of Add transaction, and saving a new value has to record the difference from
 * the current one, not the value itself
 */
test('updating a value records the difference and shows the new value everywhere', async ({ page, request }) => {
  const user = await signUpUser(request)
  const house = await createAccount(request, user, {
    name: 'House',
    accountType: 'property',
    startingBalance: 65_000_000,
  })
  await logInViaApi(page, user)
  await openPage(page, `/accounts/${house.id}`)
  const rows = page.getByTestId(/^transaction-row-/)
  await expect(page.getByText('Current value', { exact: true })).toBeVisible()
  await expect(rows).toHaveCount(1)
  await expect(page.getByRole('button', { name: /^(Add transaction|Import)/ })).toHaveCount(0)
  await expect(page.getByText(/ by spending$|^Monthly cash flow$/)).toHaveCount(0)

  const rise = await openModal(page, ['Update value'], 'Update value')
  await rise.getByLabel('Current value').fill('680000')
  await rise.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(rise).toBeHidden()
  await expect(rows).toHaveCount(2)
  await expect(rows.filter({ hasText: '+$30,000.00' })).toHaveCount(1)
  await expect(page.getByText('$680,000.00', { exact: true }).first()).toBeVisible()

  // The dialogue opens on the value just saved, so a fall is worked out from it
  const fall = await openModal(page, ['Update value'], 'Update value')
  await expect(fall.getByLabel('Current value')).toHaveValue('680000.00')
  await fall.getByLabel('Current value').fill('668000')
  await fall.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(fall).toBeHidden()
  await expect(rows).toHaveCount(3)
  await expect(rows.filter({ hasText: `${MINUS}$12,000.00` })).toHaveCount(1)

  await openPage(page, '/accounts')
  await expect(getAccountRow(page, 'House')).toContainText('$668,000.00')
})

/**
 * Guards the transaction form on a property's own value. It says that the change sets the value and refuses a
 * day after today, both decided by the kind of account the form holds
 */
test("a property's value explains itself in the transaction form and takes no later day", async ({ page, request }) => {
  const user = await signUpUser(request)
  const house = await createAccount(request, user, {
    name: 'House',
    accountType: 'property',
    startingBalance: 65_000_000,
  })
  await logInViaApi(page, user)
  const today = await pinToday(page)
  await openPage(page, `/accounts/${house.id}`)

  await page.getByTestId(/^transaction-row-/).click()
  const form = page.getByRole('dialog', { name: 'Edit transaction', exact: true })
  await expect(form.getByText("This sets the account's value on this date. Later values stay the same.")).toBeVisible()

  // The calendar strikes a later day out with the reason, and leaves today to pick
  await form.getByRole('button', { name: 'Open calendar', exact: true }).click()
  const calendar = page.getByRole('dialog', { name: 'Choose date', exact: true })
  const tomorrow = calendar.locator(`[data-iso="${addDays(today, 1)}"]`)
  await expect(tomorrow).toHaveAttribute('aria-disabled', 'true')
  await expect(tomorrow).toHaveAccessibleDescription("Can't be after today")
  await expect(calendar.locator(`[data-iso="${today}"]`)).not.toHaveAttribute('aria-disabled')
  await page.keyboard.press('Escape')
  await expect(calendar).toBeHidden()

  await typeDate(page, 'Date', addDays(today, 7))
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(form.getByRole('alert')).toHaveText("Can't be after today")
})
