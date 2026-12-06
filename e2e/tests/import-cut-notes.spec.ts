import { expect, test } from '@playwright/test'

import { createAccount, signUpUser } from '../support/api'
import { commitImport, logInViaApi, openPage } from '../support/app'

// Runs on desktop only: what the preview and the finished import say about a cut note is the same at every size

const LIMIT = 500
const CSV = [
  'Date,Amount,Category,Merchant,Notes',
  `2024-03-15,-12.50,Groceries,Market,${'x'.repeat(620)}`,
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
  await expect(page.getByRole('button', { name: 'Collapse rows worth a look' })).toBeVisible()
  await expect(page.getByText('1 row worth a look', { exact: true })).toBeVisible()
  await expect(page.getByText('The note is 620 characters, so the import keeps only its first 500 characters')).toBeVisible()

  expect((await commitImport(page)).status()).toBe(200)
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Import complete', { exact: true })).toBeVisible({ timeout: 20000 })

  // The summary stays the success colour and the line about the cut note is a colour of its own
  await expect(dialog.locator('p:not(.sr-only)').filter({ hasText: /cut to 500 characters/ })).toHaveText('1 note cut to 500 characters')
  const colours = await dialog.locator('p:not(.sr-only)').evaluateAll((nodes) =>
    nodes.map((node) => ({ text: node.textContent ?? '', colour: getComputedStyle(node).color })),
  )
  const summary = colours.find((entry) => /transactions?\s+imported/.test(entry.text))
  const warning = colours.find((entry) => /cut to 500 characters/.test(entry.text))
  expect(summary, 'the summary is drawn').toBeDefined()
  expect(summary?.text).not.toContain('cut')
  expect(warning?.colour, 'the cut notes are not drawn in the summary colour').not.toBe(summary?.colour)
  // The warning colour is the app's own, as a probe given the token draws it
  const warningToken = await page.evaluate(() => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--app-warning-text)'
    document.body.appendChild(probe)
    const colour = getComputedStyle(probe).color
    probe.remove()
    return colour
  })
  expect(warning?.colour).toBe(warningToken)
})
