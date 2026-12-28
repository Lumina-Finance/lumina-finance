import { expect, test, type Page } from '@playwright/test'

import { signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'

// Runs on desktop alone: the dates and the saved choice work the same at every size

// The suite turns the effects off for every other test, so this one starts from a new browser
test.use({ storageState: { cookies: [], origins: [] } })

/** Sets the browser's day, at noon in the test timezone, without stopping its timers */
async function setDay(page: Page, ymd: string) {
  await page.clock.setFixedTime(new Date(`${ymd}T12:00:00-05:00`))
}

/**
 * Opens the dashboard and checks that no fireworks play. They start a moment after it has loaded, so the clock moves
 * past that. The count is read once, since a check that retries would wait out a show and pass
 */
async function expectNoFireworks(page: Page) {
  await openPage(page, '/')
  await page.waitForLoadState('networkidle')
  await page.clock.runFor(5000)
  expect(await page.getByRole('dialog', { name: 'Happy New Year' }).count()).toBe(0)
}

test('shows snow and a hat over Christmas until they are turned off', async ({ page, request }) => {
  const user = await signUpUser(request)
  await setDay(page, '2026-12-24')
  await logInViaApi(page, user)
  await openPage(page, '/')

  const snow = page.getByTestId('snowfall')
  const hat = page.getByTestId('christmas-hat')
  const effects = page.getByRole('switch', { name: 'Holiday effects' })
  await expect(effects).toBeChecked()
  await expect(snow).toHaveCount(1)
  await expect(hat).toBeVisible()

  await page.getByText('Holiday effects', { exact: true }).click()
  await expect(snow).toHaveCount(0)
  await expect(hat).toHaveCount(0)

  await openPage(page, '/')
  await expect(effects).not.toBeChecked()
  await expect(snow).toHaveCount(0)

  await page.getByText('Holiday effects', { exact: true }).click()
  await expect(snow).toHaveCount(1)

  await setDay(page, '2026-12-29')
  await openPage(page, '/')
  await expect(page.getByRole('link', { name: 'Transactions', exact: true }).first()).toBeVisible()
  await expect(effects).toHaveCount(0)
  await expect(snow).toHaveCount(0)
  await expect(hat).toHaveCount(0)

  // Reduced motion takes the snow away and leaves the still hat
  await setDay(page, '2026-12-24')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openPage(page, '/')
  await expect(hat).toBeVisible()
  await expect(snow).toHaveCount(0)
  await page.emulateMedia({ reducedMotion: null })

  // Turned off at Christmas, they stay off at New Year
  await page.getByText('Holiday effects', { exact: true }).click()
  await expect(hat).toHaveCount(0)
  await setDay(page, '2027-01-02')
  await expectNoFireworks(page)
})

test('plays the New Year fireworks once a year', async ({ page, request, browser }) => {
  const user = await signUpUser(request)
  await setDay(page, '2027-01-02')
  await logInViaApi(page, user)
  await openPage(page, '/')

  // They end on their own and hand the page back
  const show = page.getByRole('dialog', { name: 'Happy New Year' })
  await expect(show).toBeVisible()
  await expect(show).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByRole('switch', { name: 'Holiday effects' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Transactions', exact: true }).first().click()
  await expect(page).toHaveURL(/\/transactions$/)

  await expectNoFireworks(page)

  // Setting a page's clock twice puts it seconds ahead of its fades, and they wait to catch up, so the same browser's
  // saved data carries on in a new window
  const nextYear = await browser.newContext({ storageState: await page.context().storageState() })
  const nextPage = await nextYear.newPage()
  await setDay(nextPage, '2028-01-02')
  await openPage(nextPage, '/')
  const nextShow = nextPage.getByRole('dialog', { name: 'Happy New Year' })
  await expect(nextShow).toBeFocused()
  await nextPage.keyboard.press('Escape')
  await expect(nextShow).toHaveCount(0, { timeout: 3000 })
  await nextYear.close()
})
