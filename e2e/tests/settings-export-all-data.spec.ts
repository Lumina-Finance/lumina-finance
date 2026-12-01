import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

import { signUpUser, todayInTestTimezone } from '../support/api'
import { logInViaApi, openPage, typeDate } from '../support/app'

// Runs on desktop only: it sets the 1280px and 390px widths it checks itself

// The archive's contents are the backend's tests. These cover the Export all data item in the settings menus
// and the dialogue it opens. The dialogue asks for a date range before anything downloads

const EXPORT_BUTTON = { name: 'Export all data', exact: true } as const
const DIALOGUE_NAME = { name: 'Export all data', exact: true } as const
const RANGE_CHOICE = { name: 'Choose a date range', exact: true } as const

/** Opens the dialogue from the settings sidebar, or from the compact menu on a phone */
async function openExportDialogue(page: Page) {
  const menuToggle = page.locator('[aria-controls="settings-mobile-section-menu"]')
  const menu = page.locator('#settings-mobile-section-menu')
  if (await menuToggle.isVisible()) {
    if (!(await menu.isVisible())) await menuToggle.click()
    await menu.getByRole('button', EXPORT_BUTTON).click()
  } else {
    await page.getByRole('button', EXPORT_BUTTON).click()
  }
  const dialogue = page.getByRole('dialog', DIALOGUE_NAME)
  await expect(dialogue).toBeVisible()
  return dialogue
}

test('saves the archive of everything the user owns, named for the day', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)

  // All time is what the dialogue starts on, so the range fields are not there
  await expect(dialogue.getByRole('checkbox', RANGE_CHOICE)).not.toBeChecked()
  await expect(dialogue.getByRole('group', { name: 'From', exact: true })).toHaveCount(0)

  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const download = await downloadStarted

  expect(download.suggestedFilename()).toBe(`lumina-finance-export-${todayInTestTimezone()}.zip`)

  // Every ZIP file opens with these two letters, so a saved error page or an empty file fails here
  const saved = await readFile((await download.path())!)
  expect(saved.subarray(0, 2).toString('latin1')).toBe('PK')
  await expect(dialogue).toBeHidden()
})

test('exports only the range the user chose, and names the file for it', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)

  await dialogue.getByRole('checkbox', RANGE_CHOICE).check()
  await typeDate(page, 'From', '2024-01-01')
  await typeDate(page, 'To', '2024-12-31')

  const requested = page.waitForRequest((sent) => sent.url().includes('/me/export'))
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const url = new URL((await requested).url())
  const download = await downloadStarted

  expect(url.searchParams.get('from_date')).toBe('2024-01-01')
  expect(url.searchParams.get('to_date')).toBe('2024-12-31')
  expect(download.suggestedFilename()).toBe('lumina-finance-export-2024-01-01-to-2024-12-31.zip')
  await expect(dialogue).toBeHidden()
})

test('exports from a start with no end when the end is left empty', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)

  await dialogue.getByRole('checkbox', RANGE_CHOICE).check()
  await typeDate(page, 'From', '2024-01-01')

  const requested = page.waitForRequest((sent) => sent.url().includes('/me/export'))
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const url = new URL((await requested).url())
  const download = await downloadStarted

  expect(url.searchParams.get('from_date')).toBe('2024-01-01')
  expect(url.searchParams.has('to_date')).toBe(false)
  expect(download.suggestedFilename()).toBe('lumina-finance-export-from-2024-01-01.zip')
})

test('holds the export while an end date is begun and not finished, and runs once it is whole or cleared', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)
  let requests = 0
  page.on('request', (sent) => {
    if (sent.url().includes('/me/export')) requests += 1
  })

  await dialogue.getByRole('checkbox', RANGE_CHOICE).check()
  await typeDate(page, 'From', '2024-01-01')
  const to = page.getByRole('group', { name: 'To', exact: true })
  await to.getByRole('textbox', { name: 'Year', exact: true }).fill('2024')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()

  await expect(dialogue.getByRole('alert').filter({ hasText: 'Enter the whole date, or clear it' })).toBeVisible()
  expect(requests).toBe(0)

  // Finishing the date lets the export run
  await to.getByRole('textbox', { name: 'Month', exact: true }).fill('12')
  await to.getByRole('textbox', { name: 'Day', exact: true }).fill('31')
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  expect((await downloadStarted).suggestedFilename()).toBe('lumina-finance-export-2024-01-01-to-2024-12-31.zip')
})

test('holds the export while a start date is begun and not finished, and when the start falls after the end', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)
  let requests = 0
  page.on('request', (sent) => {
    if (sent.url().includes('/me/export')) requests += 1
  })

  await dialogue.getByRole('checkbox', RANGE_CHOICE).check()
  await page.getByRole('group', { name: 'From', exact: true }).getByRole('textbox', { name: 'Year', exact: true }).fill('2024')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  await expect(dialogue.getByRole('alert').filter({ hasText: 'Enter the whole date, or clear it' })).toBeVisible()

  // Whole dates in the wrong order are held too
  await typeDate(page, 'From', '2024-12-31')
  await typeDate(page, 'To', '2024-01-01')
  await expect(dialogue.getByRole('alert')).toBeVisible()
  // The crossed dates already show their message, so the press itself has to be seen sending nothing
  const sent = page.waitForRequest((candidate) => candidate.url().includes('/me/export'), { timeout: 3_000 }).then(
    () => true,
    () => false,
  )
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  expect(await sent).toBe(false)
  expect(requests).toBe(0)
})

test('forgets a date begun and not finished when the range is switched off and on again', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)

  await dialogue.getByRole('checkbox', RANGE_CHOICE).check()
  await page.getByRole('group', { name: 'From', exact: true }).getByRole('textbox', { name: 'Year', exact: true }).fill('2024')
  await dialogue.getByRole('checkbox', RANGE_CHOICE).uncheck()
  await dialogue.getByRole('checkbox', RANGE_CHOICE).check()

  // The date begun was forgotten, so nothing is left unfinished and Export runs with no limit
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  expect((await downloadStarted).suggestedFilename()).toBe(`lumina-finance-export-${todayInTestTimezone()}.zip`)
})

test('keeps the dialogue open with the server\'s reason when the range is too large, and lets the range change', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)
  let downloads = 0
  page.on('download', () => (downloads += 1))

  const reason = 'This export is too large, so please choose an end date of Jun 14, 2014 or earlier, or a shorter range'
  await page.route('**/me/export*', (route) =>
    route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ detail: reason, export_too_large: { latest_end: '2014-06-14' } }),
    }),
  )
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()

  await expect(dialogue.getByText(`Nothing was downloaded: ${reason[0].toLowerCase()}${reason.slice(1)}`, { exact: true })).toBeVisible()
  expect(downloads).toBe(0)
  await expect(dialogue.getByRole('button', { name: 'Export', exact: true })).toBeEnabled()

  // The range can be shortened and tried again
  await page.unroute('**/me/export*')
  await dialogue.getByRole('checkbox', RANGE_CHOICE).check()
  // The reason belonged to the range before it was changed, so it goes
  await expect(dialogue.getByText('Nothing was downloaded', { exact: false })).toHaveCount(0)
  await typeDate(page, 'From', '2014-01-01')
  await typeDate(page, 'To', '2014-06-14')
  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  expect((await downloadStarted).suggestedFilename()).toBe('lumina-finance-export-2014-01-01-to-2014-06-14.zip')
})

test('says nothing was downloaded when the export fails, and Export works again', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)
  let downloads = 0
  page.on('download', () => (downloads += 1))

  await page.route('**/me/export*', (route) => route.fulfill({ status: 500, body: 'boom' }))
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()

  await expect(
    dialogue.getByText('Oops, something went wrong and nothing was downloaded. Please try again.', { exact: true }),
  ).toBeVisible()
  expect(downloads).toBe(0)
  await expect(dialogue.getByRole('button', { name: 'Export', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', EXPORT_BUTTON)).toHaveAttribute('aria-busy', 'false')
})

test('sits under Migrate in the settings sidebar, at its width', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')

  const migrateBox = (await page.getByRole('button', { name: 'Migrate', exact: true }).boundingBox())!
  const exportButton = page.getByRole('button', EXPORT_BUTTON)
  const exportBox = (await exportButton.boundingBox())!
  expect(exportBox.y).toBeGreaterThan(migrateBox.y + migrateBox.height - 1)
  expect(exportBox.x).toBe(migrateBox.x)
  expect(exportBox.width).toBe(migrateBox.width)
})

// The compact menu unmounts its items when it closes, so the page has to own the dialogue and the download
test('opens the dialogue from the compact settings menu and finishes the download', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')

  const menuToggle = page.locator('[aria-controls="settings-mobile-section-menu"]')
  await menuToggle.click()
  const menu = page.locator('#settings-mobile-section-menu')
  const migrateBox = (await menu.getByRole('button', { name: 'Migrate', exact: true }).boundingBox())!
  const exportButton = menu.getByRole('button', EXPORT_BUTTON)
  expect((await exportButton.boundingBox())!.y).toBeGreaterThan(migrateBox.y + migrateBox.height - 1)

  await exportButton.click()
  const dialogue = page.getByRole('dialog', DIALOGUE_NAME)
  await expect(dialogue).toBeVisible()

  const downloadStarted = page.waitForEvent('download')
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()
  const download = await downloadStarted
  expect(download.suggestedFilename()).toBe(`lumina-finance-export-${todayInTestTimezone()}.zip`)
  await expect(dialogue).toBeHidden()
})

// A refusal the server gave no words for says what the shared wording says, not what the transactions export says
test('names a refused export in the shared words', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const dialogue = await openExportDialogue(page)

  await page.route('**/me/export*', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }))
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()

  await expect(
    dialogue.getByText('Nothing was downloaded: the request was refused. Please refresh the page and try again.', { exact: true }),
  ).toBeVisible()
})
