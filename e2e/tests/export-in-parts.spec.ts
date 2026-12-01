/**
 * Guards exports reaching the browser in parts: a ledger too long for one response is fetched part by
 * part and still saves as one file holding every row, for the transactions CSV and for the full export
 */
import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'

import { asUser, createAccount, daysFromTodayInTestTimezone, saveStagedRun, signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the parts are fetched the same way at every size

// A note holds at most 500 characters, so a few thousand of the longest make the file pass one part's 2 MiB
const ROWS = 4_500
const LONG_NOTE = 'x'.repeat(490)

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
  const staged = await request.post(`${API_BASE_URL}/transactions/import/runs/${runId}/rows`, {
    headers,
    data: {
      start_row_index: 0,
      accounts: [{ source: 'Everyday', account_id: account.id }],
      categories: [{ source: 'Bulk', create: { name: 'Bulk', kind: 'expense' } }],
      rows: Array.from({ length: ROWS }, (_, index) => ({
        account_source: 'Everyday',
        category_source: 'Bulk',
        dt: daysFromTodayInTestTimezone(-(index % 60)),
        amount: `-${index + 1}.00`,
        notes: `${index} ${LONG_NOTE}`,
        tag_names: [],
      })),
    },
  })
  expect(staged.status()).toBe(204)
  await saveStagedRun(request, headers, runId)
  return user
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

  await page.getByRole('button', { name: 'Export all', exact: true }).click()
  const downloadStarted = page.waitForEvent('download')
  await page.getByRole('dialog').getByRole('button', { name: 'Download all', exact: true }).click()
  const file = await readFile((await (await downloadStarted).path())!, 'utf8')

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

  const downloadStarted = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export all data', exact: true }).filter({ visible: true }).first().click()
  const archive = await readFile((await (await downloadStarted).path())!)

  // A ZIP names each file in plain text in its directory, and the directory ends the archive
  expect(archive.subarray(0, 2).toString()).toBe('PK')
  expect(archive.includes(Buffer.from('transactions.csv'))).toBe(true)
  expect(archive.subarray(-22, -18).toString('hex')).toBe('504b0506')
  expect(exportRequests.length).toBeGreaterThan(1)
  expect(exportRequests[0]).toBe('')
})
