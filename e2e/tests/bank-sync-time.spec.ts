import { expect, test, type Page, type Route } from '@playwright/test'

import { asUser, signUpUser } from '../support/api'
import { chooseFromDropdown, logInViaApi, openPage } from '../support/app'
import { NEEDS_BANK_SYNC } from '../support/bankSyncServer'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the three lists save the same way at every size

// The daily sync time saves as each of its three lists changes, through the profile the page keeps
// in memory, so a reload shows what the server stored rather than what the page last drew
const HOUR = 'Daily sync time hour'
const MINUTES = 'Daily sync time minutes'
const PERIOD = 'Daily sync time AM or PM'
const SAVED = 'Daily sync time saved.'

async function openSetting(page: Page) {
  await openPage(page, '/settings#bank-connections')
  return page.locator('#bank-connections')
}

async function expectShown(page: Page, hour: string, minutes: string, period: string) {
  const section = page.locator('#bank-connections')
  await expect(section.getByRole('combobox', { name: HOUR })).toHaveText(hour)
  await expect(section.getByRole('combobox', { name: MINUTES })).toHaveText(minutes)
  await expect(section.getByRole('combobox', { name: PERIOD })).toHaveText(period)
}

test('Daily sync time saves each change and shows it after a reload', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  const section = await openSetting(page)

  await test.step('starts at 6:00 PM', async () => {
    await expectShown(page, '6', '00', 'PM')
  })

  await test.step('saves 7:30 AM one list at a time', async () => {
    await chooseFromDropdown(section, HOUR, '7')
    await expect(page.getByRole('status').filter({ hasText: SAVED })).toBeVisible()
    await chooseFromDropdown(section, MINUTES, '30')
    await chooseFromDropdown(section, PERIOD, 'AM')
    await expect
      .poll(async () => (await (await request.get(`${API_BASE_URL}/me`, { headers: asUser(user) })).json()).bank_sync_time)
      .toBe('07:30:00')
  })

  await test.step('shows 7:30 AM after a reload', async () => {
    await openSetting(page)
    await expectShown(page, '7', '30', 'AM')
  })
})

test('Daily sync time keeps a change made while the one before it saves', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  const section = await openSetting(page)

  // The first save is held until the second change is made, so the second always lands mid-save
  let releaseFirst: () => void = () => {}
  const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve))
  let saves = 0
  await page.route('**/me', async (route: Route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    saves += 1
    if (saves === 1) await firstHeld
    return route.fallback()
  })

  await chooseFromDropdown(section, HOUR, '7')
  await expect.poll(() => saves).toBe(1)
  await chooseFromDropdown(section, MINUTES, '30')
  await expectShown(page, '7', '30', 'PM')
  releaseFirst()

  await expect
    .poll(async () => (await (await request.get(`${API_BASE_URL}/me`, { headers: asUser(user) })).json()).bank_sync_time)
    .toBe('19:30:00')
  expect(saves).toBe(2)
  await expectShown(page, '7', '30', 'PM')
})

test('Daily sync time goes back to the saved time with the reason when a save is refused', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  const section = await openSetting(page)
  const reason = 'Daily sync time must be on the hour or half hour'
  await page.route('**/me', (route: Route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ detail: reason }) })
      : route.fallback(),
  )

  await chooseFromDropdown(section, HOUR, '7')

  await expect(section.getByRole('alert')).toContainText(reason)
  await expectShown(page, '6', '00', 'PM')
})
