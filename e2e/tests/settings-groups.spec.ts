/**
 * Guards moving around Settings: the tabs of a wide window, the list of sections of a narrow one, and the
 * browser's Back between them. Also guards what is open against a window that changes width, since turning a
 * tablet once swapped the page's layout and lost the dialogue and the edits on it
 */
import { expect, test } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { getSettingsEntry, getSettingsTab } from '../support/settings'

// Runs on desktop only: it sets the widths it checks itself, 1280px with the tabs and 1000px or 390px with the list

const WIDE = { width: 1280, height: 800 }
const TURNED = { width: 1000, height: 1280 }
const PHONE = { width: 390, height: 844 }

test('opens a group from its tab, and goes back to the one before', async ({ page, request }) => {
  await page.setViewportSize(WIDE)
  await logInViaApi(page, await signUpUser(request))
  await openPage(page, '/settings')
  await expect(getSettingsTab(page, 'Account')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('#profile')).toBeVisible()

  await getSettingsTab(page, 'Transactions').click()
  await expect(getSettingsTab(page, 'Transactions')).toHaveAttribute('aria-current', 'page')
  await expect(getSettingsTab(page, 'Account')).not.toHaveAttribute('aria-current')
  for (const id of ['categories', 'merchants', 'tags']) await expect(page.locator(`#${id}`)).toBeVisible()
  await expect(page.locator('#profile')).toHaveCount(0)

  await page.goBack()
  await expect(getSettingsTab(page, 'Account')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('#profile')).toBeVisible()
})

test('opens one section from the list on a phone, and goes back to the list', async ({ page, request }) => {
  await page.setViewportSize(PHONE)
  await logInViaApi(page, await signUpUser(request))
  await openPage(page, '/settings')

  await getSettingsEntry(page, 'Merchants').click()
  await expect(page.locator('#merchants')).toBeVisible()
  await expect(page.locator('#categories')).toHaveCount(0)
  await expect(getSettingsEntry(page, 'Merchants')).toHaveCount(0)

  await page.locator('#app-page-content').getByRole('button', { name: 'Settings', exact: true }).click()
  await expect(getSettingsEntry(page, 'Merchants')).toBeVisible()
  await expect(page.locator('#merchants')).toHaveCount(0)
})

test('keeps an edit on screen when the window narrows and widens again', async ({ page, request }) => {
  await page.setViewportSize(WIDE)
  await logInViaApi(page, await signUpUser(request))
  await openPage(page, '/settings')
  const security = page.locator('#security')
  await security.getByRole('button', { name: 'Change', exact: true }).click()
  const password = security.getByLabel('New password', { exact: true })
  await password.fill('half-typed')

  await page.setViewportSize(TURNED)
  await expect(getSettingsTab(page, 'Account')).toBeHidden()
  await expect(password).toHaveValue('half-typed')

  await page.setViewportSize(WIDE)
  await expect(getSettingsTab(page, 'Account')).toBeVisible()
  await expect(password).toHaveValue('half-typed')
})

test('keeps the section opened from the list on screen when the window widens', async ({ page, request }) => {
  await page.setViewportSize(TURNED)
  await logInViaApi(page, await signUpUser(request))
  await openPage(page, '/settings')
  await getSettingsEntry(page, 'Security').click()
  const security = page.locator('#security')
  await security.getByRole('button', { name: 'Change', exact: true }).click()
  const password = security.getByLabel('New password', { exact: true })
  await password.fill('half-typed')

  await page.setViewportSize(WIDE)
  await expect(page.locator('#profile')).toBeVisible()
  await expect(password).toHaveValue('half-typed')
})
