import { expect, test } from '@playwright/test'

import { createAccount, signUpUser } from '../support/api'
import { commitImport, logInViaApi, openPage } from '../support/app'

// Runs on desktop only: what the preview and the finished import say about a cut note is the same at every size

const LIMIT = 500
const CSV = [
  'Date,Amount,Category,Merchant,Notes',
  `2024-03-15,-12.50,Groceries,Market,${'x'.repeat(LIMIT + 120)}`,
  `2024-03-16,-4.00,Groceries,Market,${'y'.repeat(LIMIT)}`,
  '2024-03-17,-3.00,Groceries,Market,short',
].join('\n')

test('marks the row whose note is cut in the preview, and says so in the warning colour once the import is done', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday', startingBalance: 10000 })
  await logInViaApi(page, user)
  await openPage(page, `/settings/imports?account=${account.id}`)

  const upload = page.locator('input[type="file"][accept=".csv,text/csv"]')
  await expect(upload).toBeEnabled()
  await upload.setInputFiles({ name: 'notes.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) })

  // Only the first row is over the limit, the second sits on it, so one row is worth a look
  const worthALook = page.getByRole('button', { name: 'Expand rows worth a look' })
  await expect(worthALook).toBeVisible()
  await expect(page.getByText('1 row worth a look', { exact: true })).toBeVisible()
  await worthALook.click()
  await expect(page.getByText('The note is over 500 characters, so the import keeps only its first 500')).toBeVisible()

  expect((await commitImport(page)).status()).toBe(200)
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Import complete')).toBeVisible({ timeout: 20000 })

  // The summary stays the success colour and the line about the cut note is a colour of its own
  await expect(dialog.getByText(/cut to 500 characters/)).toHaveText('1 note cut to 500 characters')
  const colours = await dialog.locator('p').evaluateAll((nodes) =>
    nodes.map((node) => ({ text: node.textContent ?? '', colour: getComputedStyle(node).color })),
  )
  const summary = colours.find((entry) => /transactions? imported/.test(entry.text))
  const warning = colours.find((entry) => /cut to 500 characters/.test(entry.text))
  expect(summary, 'the summary is drawn').toBeDefined()
  expect(summary?.text).not.toContain('cut')
  expect(warning?.colour, 'the cut notes are not drawn in the summary colour').not.toBe(summary?.colour)
})
