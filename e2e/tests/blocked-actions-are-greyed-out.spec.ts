import { expect, test } from '@playwright/test'

import {
  createAccount,
  createCategory,
  createTransaction,
  daysFromTodayInTestTimezone,
  signUpUser,
  startOfDayInTestTimezone,
} from '../support/api'
import { logInViaApi, openPage, readSettledBox } from '../support/app'

// Runs on desktop only: whether a held-off control looks and acts held off does not change with the width

/**
 * Guards actions the app won't allow being greyed out with their reason in a tooltip. Each used to show
 * a red error: the Archive switch in Edit account under its row, Add budget's start date and Add budget's
 * 101st category. The start date's message sat on a label row too narrow for it and pushed the date
 * fields out of line
 */

const ARCHIVE_REASON =
  "This account can't be archived because it has future dated transactions. Please delete them or adjust date before archiving the account."

test('holds the archive switch off with its reason in a tooltip, and a click or Space changes nothing', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createTransaction(request, user, {
    accountId: account.id,
    categoryName: 'Groceries',
    amount: -5000,
    date: daysFromTodayInTestTimezone(5),
  })
  await logInViaApi(page, user)
  await openPage(page, `/accounts/${account.id}`)
  await page.getByRole('button', { name: 'Edit account', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit account', exact: true })
  const archiveSwitch = dialog.getByRole('switch', { name: /Archive account/ })
  // The tooltip holds no text until a reason is shown, and the delete panel keeps one of its own for its shortcut
  const reasonTooltip = page.getByTestId('disabled-reason-tooltip').filter({ hasText: ARCHIVE_REASON })

  await test.step('shows no error before anyone touches it, and describes the switch with the reason', async () => {
    await expect(archiveSwitch).toHaveAttribute('aria-disabled', 'true')
    await expect(archiveSwitch).toHaveAccessibleDescription(ARCHIVE_REASON)
    await expect(dialog.getByText(ARCHIVE_REASON)).toBeHidden()
    // The track fades. The switch's own box carries the focus ring, and it does not
    await expect(archiveSwitch.locator('~ .app-switch-track')).toHaveCSS('opacity', '0.6')
    await expect(archiveSwitch.locator('xpath=..')).toHaveCSS('opacity', '1')
    await expect(reasonTooltip).toHaveCount(0)
  })

  await test.step('shows the reason in a tooltip under the pointer', async () => {
    await dialog.getByText('Archive account', { exact: true }).hover()
    await expect(reasonTooltip).toBeVisible()
    // A tooltip being put away is still in the page while it fades, so visible alone would not tell
    await expect(reasonTooltip).toHaveCSS('opacity', '1')
  })

  await test.step('shows the reason again on keyboard focus', async () => {
    await page.mouse.move(0, 0)
    await expect(reasonTooltip).toHaveCount(0)
    await archiveSwitch.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(archiveSwitch).toBeFocused()
    await expect(reasonTooltip).toHaveCSS('opacity', '1')
  })

  await test.step('does nothing on a click or on Space', async () => {
    // Playwright waits forever to click what is aria-disabled, so the click is forced, as a person's would land
    await dialog.getByText('Archive account', { exact: true }).click({ force: true })
    await expect(archiveSwitch).not.toBeChecked()
    await archiveSwitch.focus()
    await page.keyboard.press('Space')
    await expect(archiveSwitch).not.toBeChecked()
    // The warning that archiving would record a balance adjustment is what a switch that turned on shows
    await expect(dialog.getByRole('alert')).toHaveCount(0)
  })
})

// A today whose earliest allowed weekly start makes the widest message any earliest day can
const WIDEST_EARLIEST_DAY_TODAY = '2023-05-28'
const NOON_MS = 12 * 60 * 60 * 1000

test('refuses a recurring start too far back in one line with the earliest day, and holds Create budget off', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  // The earliest day moves with today. From this day, 1,200 weekly periods reach back to May 29, 2000, and no
  // earliest day makes a wider message
  await page.clock.setFixedTime(startOfDayInTestTimezone(WIDEST_EARLIEST_DAY_TODAY).getTime() + NOON_MS)
  await openPage(page, '/budgets')
  await page.getByRole('button', { name: 'New budget', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add budget', exact: true })
  await dialog.getByRole('button', { name: 'Weekly', exact: true }).click()

  const start = dialog.getByRole('group', { name: 'First period start', exact: true })
  const fillStart = async (year: string, month: string, day: string) => {
    await start.getByRole('textbox', { name: 'Year', exact: true }).fill(year)
    await start.getByRole('textbox', { name: 'Month', exact: true }).fill(month)
    await start.getByRole('textbox', { name: 'Day', exact: true }).fill(day)
    await dialog.getByLabel('Period length').click()
  }
  const create = dialog.getByTestId('budget-submit')

  await fillStart('1960', '01', '01')

  const message = dialog.getByRole('alert').filter({ hasText: /^Must be on or after / })
  await expect(message).toBeVisible()
  const earliest = ((await message.textContent()) ?? '').replace('Must be on or after ', '').replaceAll(' ', ' ')
  expect(earliest).toBe('May 29, 2000')

  await test.step('keeps the message on one line and the date field level with Period length', async () => {
    const lineHeight = await message.evaluate((element) => Number.parseFloat(getComputedStyle(element).lineHeight))
    expect((await readSettledBox(message)).height).toBeLessThanOrEqual(lineHeight + 1)
    const lengthBox = (await dialog.getByLabel('Period length').boundingBox())!
    const startBox = (await start.boundingBox())!
    expect(Math.abs(startBox.y - lengthBox.y)).toBeLessThanOrEqual(1)
  })

  await test.step('holds Create budget off with the limit and the same day as its reason, and a click opens nothing new', async () => {
    await expect(create).toHaveAttribute('aria-disabled', 'true')
    await expect(create).toHaveAccessibleDescription(
      `A budget can go back at most 1,200 periods. Please choose a date on or after ${earliest}.`,
    )
    await create.click({ force: true })
    await create.focus()
    await page.keyboard.press('Enter')
    await expect(dialog.getByText('Name is required')).toHaveCount(0)
  })

  await test.step('accepts the day the message names', async () => {
    const day = new Date(`${earliest} 12:00:00 UTC`)
    await fillStart(
      String(day.getUTCFullYear()),
      String(day.getUTCMonth() + 1).padStart(2, '0'),
      String(day.getUTCDate()).padStart(2, '0'),
    )
    await expect(message).toHaveCount(0)
    await expect(create).not.toHaveAttribute('aria-disabled', 'true')
  })
})

test('keeps the limit as Create budget’s reason after a refused press, once the start date is the first problem', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/budgets')
  await page.getByRole('button', { name: 'New budget', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add budget', exact: true })
  const create = dialog.getByTestId('budget-submit')

  await create.click()
  await expect(dialog.getByText('Name is required').first()).toBeVisible()

  await dialog.getByRole('button', { name: 'Weekly', exact: true }).click()
  await dialog.getByLabel('Name', { exact: true }).fill('Old budget')
  await dialog.getByLabel('Limit', { exact: true }).fill('500')
  // No category is chosen, so the refusal stands while the start date becomes the first field with a problem
  const start = dialog.getByRole('group', { name: 'First period start', exact: true })
  await start.getByRole('textbox', { name: 'Year', exact: true }).fill('1960')
  await start.getByRole('textbox', { name: 'Month', exact: true }).fill('01')
  await start.getByRole('textbox', { name: 'Day', exact: true }).fill('01')
  await dialog.getByLabel('Period length').click()

  await expect(create).toHaveAttribute('aria-disabled', 'true')
  await expect(create).toHaveAccessibleDescription(
    /^A budget can go back at most 1,200 periods\. Please choose a date on or after /,
  )
})

test('holds the categories not yet chosen off once a budget tracks 100, and frees them when one is unticked', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  const names = Array.from({ length: 101 }, (_, index) => `Limit ${String(index).padStart(3, '0')}`)
  for (let start = 0; start < names.length; start += 20) {
    await Promise.all(names.slice(start, start + 20).map((name) => createCategory(request, user, { name })))
  }
  await logInViaApi(page, user)
  await openPage(page, '/budgets')
  await page.getByRole('button', { name: 'New budget', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add budget', exact: true })
  await dialog.getByPlaceholder('Search categories...').fill('Limit ')
  const rows = dialog.getByRole('button', { name: /^Limit \d{3}$/ })
  await expect(rows).toHaveCount(101)
  const reason = 'A budget can track up to 100 categories. Please untick one to pick another.'
  const reasonTooltip = page.getByTestId('disabled-reason-tooltip').filter({ hasText: reason })

  await test.step('lets 100 be ticked, one after another', async () => {
    // One click per row from inside the page, as a person's hundred clicks would land
    await rows.evaluateAll((buttons) => buttons.slice(0, 100).forEach((button) => (button as HTMLElement).click()))
    await expect(dialog.getByText('100 selected', { exact: true })).toBeVisible()
  })

  const last = rows.nth(100)

  await test.step('holds the 101st off with its reason, and shows no error', async () => {
    await expect(last).toHaveAttribute('aria-disabled', 'true')
    await expect(last).toHaveAccessibleDescription(reason)
    await expect(rows.first()).not.toHaveAttribute('aria-disabled', 'true')
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await last.hover()
    await expect(reasonTooltip).toHaveCSS('opacity', '1')
  })

  await test.step('does nothing on a click, on Space or on Enter', async () => {
    await last.click({ force: true })
    await last.focus()
    await page.keyboard.press('Space')
    await page.keyboard.press('Enter')
    await expect(dialog.getByText('100 selected', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('alert')).toHaveCount(0)
  })

  await test.step('frees the row again once one is unticked', async () => {
    await rows.first().click()
    await expect(dialog.getByText('99 selected', { exact: true })).toBeVisible()
    await expect(last).not.toHaveAttribute('aria-disabled', 'true')
    await last.click()
    await expect(dialog.getByText('100 selected', { exact: true })).toBeVisible()
  })
})
