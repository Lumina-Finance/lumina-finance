/**
 * Guards exports reaching the browser in parts: a ledger too long for one response is fetched part by
 * part and still saves as one file holding every row, for the transactions CSV and for the full export.
 * Each export shows its progress in a modal while the parts arrive. Cancel export or Escape stops it with no
 * file and no failure message, and a part failing after the progress shows says why and leaves no progress behind
 */
import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

import {
  asUser,
  createAccount,
  createTransaction,
  daysFromTodayInTestTimezone,
  saveStagedRun,
  signUpUser,
} from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the parts are fetched the same way at every size

// A note holds at most 500 characters, so a few thousand of the longest make the file pass one part's 2 MiB
const ROWS = 4_500
const LONG_NOTE = 'x'.repeat(490)

// Rows of this length sent at once stay under the 750 KiB the import page sends in one request
const BATCH_ROWS = 1_000

// Export all data opens this dialogue. It asks for the days to export, then turns into the progress
const RANGE_DIALOGUE = { name: 'Export all data', exact: true } as const

/** Seeds the ledger in one staged import, since a request to create a transaction makes only one */
async function seedLongLedger(request: Parameters<typeof signUpUser>[0]) {
  const user = await signUpUser(request)
  const headers = asUser(user)
  const account = await createAccount(request, user, { name: 'Everyday' })
  const opened = await request.post(`${API_BASE_URL}/transactions/import/runs`, {
    headers,
    data: { expected_transaction_count: ROWS },
  })
  expect(opened.status()).toBe(201)
  const runId = ((await opened.json()) as { id: string }).id
  const rows = Array.from({ length: ROWS }, (_, index) => ({
    account_source: 'Everyday',
    category_source: 'Bulk',
    dt: daysFromTodayInTestTimezone(-(index % 60)),
    amount: `-${index + 1}.00`,
    notes: `${index} ${LONG_NOTE}`,
    tag_names: [],
  }))
  for (let start = 0; start < ROWS; start += BATCH_ROWS) {
    const staged = await request.post(`${API_BASE_URL}/transactions/import/runs/${runId}/rows`, {
      headers,
      data: {
        start_row_index: start,
        accounts: [{ source: 'Everyday', account_id: account.id }],
        categories: [{ source: 'Bulk', create: { name: 'Bulk', kind: 'expense' } }],
        rows: rows.slice(start, start + BATCH_ROWS),
      },
    })
    expect(staged.status()).toBe(204)
  }
  await saveStagedRun(request, headers, runId)
  return user
}

/**
 * Holds every part of an export after the first until `release` runs, so the test reads the progress at a
 * moment it chose rather than racing the parts. A held part the browser has given up on is dropped
 */
async function holdLaterParts(page: Page, path: string) {
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`${API_BASE_URL}${path}**`, async (route) => {
    if (route.request().headers()['export-part']) await released
    await route.continue().catch(() => undefined)
  })
  return release
}

/**
 * Makes a small export look like the first of two parts, 10 rows of 100, and holds the second part's
 * request, so a test can cancel an export that is still running without seeding thousands of rows
 */
async function stallAfterFirstPart(page: Page, path: string) {
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(`${API_BASE_URL}${path}`, async (route) => {
    if (route.request().headers()['export-part']) {
      await released
      await route.abort().catch(() => undefined)
      return
    }
    const response = await route.fetch()
    if (response.status() !== 200) return route.fulfill({ response })
    const headers = { ...response.headers() }
    delete headers['export-last-part']
    await route.fulfill({
      response,
      headers: { ...headers, 'export-next-part': 'held', 'export-rows-done': '10', 'export-rows-total': '100' },
    })
  })
  return release
}

/**
 * Stops the export while the second part is held, with Cancel export or with Escape, and checks the modal
 * closes, the held part is dropped, and no file or failure message follows
 */
async function cancelHeldExport(
  page: Page,
  path: string,
  release: () => void,
  { replacedFocusedButton, by = 'button' }: { replacedFocusedButton: boolean; by?: 'button' | 'escape' },
) {
  let downloads = 0
  page.on('download', () => {
    downloads += 1
  })
  const progress = page.getByRole('dialog').filter({ has: page.getByRole('progressbar', { name: 'Export' }) })
  await expect(progress.getByText('10 of 100 rows')).toBeVisible()
  await expect(progress.getByText('10%')).toBeVisible()
  const cancel = progress.getByRole('button', { name: 'Cancel export', exact: true })
  // Cancel export takes the place of the button that started the export, so it takes that button's focus
  if (replacedFocusedButton) await expect(cancel).toBeFocused()

  // The held part fails in the browser once the cancel aborts it, so a cancel that left the export running fails here
  const aborted = page.waitForEvent('requestfailed', (failed) => failed.url().startsWith(`${API_BASE_URL}${path}`))
  if (by === 'escape') await page.keyboard.press('Escape')
  else await cancel.click()
  await aborted
  release()

  await expect(progress).toBeHidden()
  expect(downloads).toBe(0)
  await expect(page.getByText(/nothing was downloaded/)).toHaveCount(0)
}

test('saves one file with every row of a ledger too long for one part', async ({ page, request }) => {
  test.setTimeout(300_000)
  const user = await seedLongLedger(request)
  await logInViaApi(page, user)
  await openPage(page, '/transactions')
  const exportRequests: string[] = []
  page.on('request', (sent) => {
    if (sent.url().startsWith(`${API_BASE_URL}/transactions/export`)) exportRequests.push(sent.headers()['export-part'] ?? '')
  })
  const release = await holdLaterParts(page, '/transactions/export')

  await page.getByRole('button', { name: 'Export all', exact: true }).click()
  const downloadStarted = page.waitForEvent('download')
  await page.getByRole('dialog').getByRole('button', { name: 'Download all', exact: true }).click()
  // The question turns into the export's progress, and the held second part keeps it on screen
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: 'Exporting all your transactions' })).toBeVisible()
  await expect(dialog.getByRole('progressbar', { name: 'Export' })).toBeVisible()
  await expect(dialog.getByText(/^[\d,]+ of 4,500 rows$/)).toBeVisible()
  release()
  const file = await readFile((await (await downloadStarted).path())!, 'utf8')
  await expect(dialog).toBeHidden()

  const lines = file.replace(/^﻿/, '').trim().split('\r\n')
  expect(lines[0]).toBe('Date,Merchant,Category,Account,Tags,Amount,Currency,Notes')
  expect(lines).toHaveLength(ROWS + 1)
  expect(new Set(lines.slice(1).map((line) => line.split(',').at(-1)!.split(' ')[0]))).toHaveProperty('size', ROWS)
  expect(exportRequests.length).toBeGreaterThan(1)
  expect(exportRequests[0]).toBe('')
  expect(exportRequests.slice(1).every((token) => token !== '')).toBe(true)
})

test('saves one archive for the full export of a ledger too long for one part', async ({ page, request }) => {
  test.setTimeout(300_000)
  const user = await seedLongLedger(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const exportRequests: string[] = []
  page.on('request', (sent) => {
    if (sent.url().startsWith(`${API_BASE_URL}/me/export`)) exportRequests.push(sent.headers()['export-part'] ?? '')
  })
  const release = await holdLaterParts(page, '/me/export')

  const downloadStarted = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export all data', exact: true }).filter({ visible: true }).first().click()
  await page.getByRole('dialog', RANGE_DIALOGUE).getByRole('button', { name: 'Export', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Exporting your data' })
  await expect(dialog.getByRole('progressbar', { name: 'Export' })).toBeVisible()
  await expect(dialog.getByText(/^[\d,]+ of [\d,]+ rows$/)).toBeVisible()
  release()
  const archive = await readFile((await (await downloadStarted).path())!)
  await expect(dialog).toBeHidden()

  // A ZIP names each file in plain text in its directory, and the directory ends the archive
  expect(archive.subarray(0, 2).toString()).toBe('PK')
  expect(archive.includes(Buffer.from('transactions.csv'))).toBe(true)
  expect(archive.subarray(-22, -18).toString('hex')).toBe('504b0506')
  expect(exportRequests.length).toBeGreaterThan(1)
  expect(exportRequests[0]).toBe('')
})

test('cancelling a CSV export closes its progress, saves nothing and says nothing went wrong', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  // Export all is held off on an empty list, so one transaction gives it something to save
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -4_250 })
  await openPage(page, '/transactions')
  const release = await stallAfterFirstPart(page, '/transactions/export')

  await page.getByRole('button', { name: 'Export all', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Download all', exact: true }).click()

  await cancelHeldExport(page, '/transactions/export', release, { replacedFocusedButton: true })
})

test('cancelling the full export from Settings saves nothing and says nothing went wrong', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const release = await stallAfterFirstPart(page, '/me/export')

  await page.getByRole('button', { name: 'Export all data', exact: true }).filter({ visible: true }).first().click()
  await page.getByRole('dialog', RANGE_DIALOGUE).getByRole('button', { name: 'Export', exact: true }).click()

  await cancelHeldExport(page, '/me/export', release, { replacedFocusedButton: true })
})

test('cancelling the export taken before deleting the profile saves nothing and says nothing went wrong', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  const release = await stallAfterFirstPart(page, '/auth/profile/export')

  await page.locator('#delete-profile').getByRole('button', { name: 'Delete profile', exact: true }).click()
  await page.getByRole('dialog', { name: 'Delete your profile and all your data?' }).getByRole('button', { name: 'Export all data' }).click()
  await page.getByRole('dialog', RANGE_DIALOGUE).getByRole('button', { name: 'Export', exact: true }).click()
  // The range dialogue closes for the identity check. Both carry the same name, and the range dialogue stays in
  // the page while it fades, so the check is the one asking for the password
  const exportCheck = page.getByRole('dialog', { name: 'Export all data' }).filter({ has: page.getByLabel('Current password') })
  await exportCheck.getByLabel('Current password').fill(user.password)
  await exportCheck.getByRole('button', { name: 'Export', exact: true }).click()
  // The identity check itself turns into the progress once the first part has passed the check, named as
  // the same export started from the Settings menu is
  const exporting = page.getByRole('dialog', { name: 'Exporting your data' })
  await expect(exporting.getByText('Please keep this page open until the file saves.')).toBeVisible()
  await expect(exporting.getByText('Verify', { exact: true })).toHaveCount(0)
  await expect(exportCheck).toHaveCount(0)

  await cancelHeldExport(page, '/auth/profile/export', release, { replacedFocusedButton: true })
})

test('Escape stops the full export from Settings and the CSV export, saving nothing', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -4_250 })
  await logInViaApi(page, user)

  await openPage(page, '/settings')
  const releaseFull = await stallAfterFirstPart(page, '/me/export')
  await page.getByRole('button', { name: 'Export all data', exact: true }).filter({ visible: true }).first().click()
  await page.getByRole('dialog', RANGE_DIALOGUE).getByRole('button', { name: 'Export', exact: true }).click()
  await cancelHeldExport(page, '/me/export', releaseFull, { replacedFocusedButton: true, by: 'escape' })

  await openPage(page, '/transactions')
  const releaseCsv = await stallAfterFirstPart(page, '/transactions/export')
  await page.getByRole('button', { name: 'Export all', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Download all', exact: true }).click()
  await cancelHeldExport(page, '/transactions/export', releaseCsv, { replacedFocusedButton: true, by: 'escape' })
})

/**
 * Answers the first part as the first of two, 10 rows of 100, and the second with the 409 of data that
 * changed between parts, so the export fails once its progress is on screen
 */
async function failSecondPart(page: Page, path: string) {
  await page.route(`${API_BASE_URL}${path}`, async (route) => {
    if (route.request().headers()['export-part']) {
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ detail: 'Your data changed during the export, so the export stopped without a file. Please export again' }),
      })
    }
    const response = await route.fetch()
    const headers = { ...response.headers() }
    delete headers['export-last-part']
    await route.fulfill({
      response,
      headers: { ...headers, 'export-next-part': 'failing', 'export-rows-done': '10', 'export-rows-total': '100' },
    })
  })
}

const DATA_CHANGED = 'Your data changed during the export, so the export stopped without a file. Please export again.'

test('a full export failing after its progress shows goes back to its dates with the reason, and closes with no old progress', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/settings')
  await failSecondPart(page, '/me/export')
  let downloads = 0
  page.on('download', () => {
    downloads += 1
  })

  await page.getByRole('button', { name: 'Export all data', exact: true }).filter({ visible: true }).first().click()
  const dialogue = page.getByRole('dialog', RANGE_DIALOGUE)
  await dialogue.getByRole('button', { name: 'Export', exact: true }).click()

  await expect(dialogue.getByText(DATA_CHANGED)).toBeVisible()
  await expect(dialogue.getByRole('checkbox', { name: 'Export all', exact: true })).toBeVisible()
  await expect(page.getByRole('progressbar', { name: 'Export' })).toHaveCount(0)

  // The progress the dialogue showed before the failure must not come back while the dialogue closes
  await dialogue.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Exporting your data' })).toHaveCount(0)
  await expect(dialogue).toBeHidden()
  await expect(page.getByRole('dialog', { name: 'Exporting your data' })).toHaveCount(0)
  expect(downloads).toBe(0)
})

test('a CSV export failing after its progress shows closes its question and says why in a message', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -4_250 })
  await logInViaApi(page, user)
  await openPage(page, '/transactions')
  await failSecondPart(page, '/transactions/export')

  await page.getByRole('button', { name: 'Export all', exact: true }).click()
  const question = page.getByRole('dialog', { name: 'Download all your transactions?' })
  await question.getByRole('button', { name: 'Download all', exact: true }).click()

  await expect(page.getByText(DATA_CHANGED)).toBeVisible()
  await expect(question).toBeHidden()
  await expect(page.getByRole('dialog', { name: 'Exporting all your transactions' })).toHaveCount(0)
  await expect(page.getByRole('progressbar', { name: 'Export' })).toHaveCount(0)
})
