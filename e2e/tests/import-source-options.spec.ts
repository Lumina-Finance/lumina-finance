import { expect, test, type Page } from '@playwright/test'

import { logInViaApi, openPage } from '../support/app'
import { createAccount, signUpUser } from '../support/api'

// Runs on desktop only: which sources each page offers is the same at every size

/**
 * Opens the Data source dropdown and checks it lists these options and no others, in this order
 */
async function expectSources(page: Page, sources: RegExp[]) {
  await page.getByRole('combobox', { name: 'Data source' }).click()
  await expect(page.getByRole('option')).toHaveText(sources)
}

test('offers only the two migrators on the migrate page', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)

  await openPage(page, '/settings/migrate')

  await expect(page.getByRole('heading', { name: 'Migrate your data', level: 1 })).toBeVisible()
  await expectSources(page, [/^Firefly III/, /^Actual Budget/])
})

test('offers only CSV, OFX and QIF when importing from the Transactions page', async ({ page, request }) => {
  const user = await signUpUser(request)
  await createAccount(request, user, { name: 'Checking' })
  await logInViaApi(page, user)

  await openPage(page, '/transactions')
  await page.getByRole('button', { name: 'Import transactions', exact: true }).click()

  await expect(page.getByRole('heading', { name: 'Import transactions', level: 1 })).toBeVisible()
  await expectSources(page, [/^CSV/, /^OFX\/QFX/, /^Quicken 3\.0 \(QIF\)/])
})

test('offers only CSV, OFX and QIF when importing into an account', async ({ page, request }) => {
  const user = await signUpUser(request)
  const checking = await createAccount(request, user, { name: 'Checking' })
  await logInViaApi(page, user)

  await openPage(page, `/accounts/${checking.id}`)
  await page.getByRole('button', { name: 'Import transactions into this account', exact: true }).click()

  await expectSources(page, [/^CSV/, /^OFX\/QFX/, /^Quicken 3\.0 \(QIF\)/])
})

test('keeps the migrate page free of an account when the address names one', async ({ page, request }) => {
  const user = await signUpUser(request)
  const checking = await createAccount(request, user, { name: 'Checking' })
  await logInViaApi(page, user)

  await openPage(page, `/settings/migrate?account=${checking.id}`)

  await expect(page.getByRole('combobox', { name: 'Data source' })).toHaveText(/^Firefly III/)
  await expect(page.getByRole('button', { name: 'Close migration' })).toBeVisible()
  await expect(page.getByText('Checking', { exact: true })).toHaveCount(0)
})
