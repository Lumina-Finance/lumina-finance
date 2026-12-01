import { expect, test, type Page } from '@playwright/test'

import { createAccount, createTransaction, signUpUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { getTransactionRowButton } from '../support/selectors'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the form's wiring is the same at every width

/**
 * Guards editing a transaction whose saved note is longer than the 500 characters a note may now be. The
 * API refuses to save such a note, so the list answer is rewritten here to hold one, as a transaction
 * recorded before the limit would. An edit that leaves Notes alone must save and send no notes, and one
 * that changes them must be refused until they are cut
 */
const TOO_LONG = 'Notes must be 500 characters or less'
const SAVED_NOTE = 'saved '.repeat(100).trim()

async function openEditOfLongNote(page: Page, id: string) {
  // Only the list answer is rewritten, since the form reads the note it opens with from there
  await page.route(`${API_BASE_URL}/transactions?**`, async (route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { id: string; notes: string | null }[]
    for (const item of body) if (item.id === id) item.notes = SAVED_NOTE
    await route.fulfill({ response, json: body })
  })
  await openPage(page, '/transactions')
  await getTransactionRowButton(page.getByTestId(`transaction-row-${id}`)).click()
  const edit = page.getByRole('dialog', { name: 'Edit transaction', exact: true })
  await expect(edit.getByRole('textbox', { name: 'Notes', exact: true })).toHaveValue(SAVED_NOTE)
  return edit
}

test('saves an edit that leaves a saved note over the limit alone, and sends no notes with it', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday Chequing' })
  const id = await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -4250 })
  await logInViaApi(page, user)
  const edit = await openEditOfLongNote(page, id)

  const sent: Record<string, unknown>[] = []
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'PATCH' && outgoing.url().includes(`/transactions/${id}`)) {
      sent.push(outgoing.postDataJSON() as Record<string, unknown>)
    }
  })
  await edit.getByLabel('Amount').fill('43.50')
  await edit.getByTestId('transaction-submit').click()

  await expect(edit).toBeHidden()
  expect(sent).toHaveLength(1)
  expect(sent[0]).toHaveProperty('amount')
  expect(sent[0]).not.toHaveProperty('notes')
})

test('refuses an edit that adds to a saved note over the limit, and sends nothing', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday Chequing' })
  const id = await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -4250 })
  await logInViaApi(page, user)
  const edit = await openEditOfLongNote(page, id)

  let patches = 0
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'PATCH' && outgoing.url().includes(`/transactions/${id}`)) patches += 1
  })
  const notes = edit.getByRole('textbox', { name: 'Notes', exact: true })
  await notes.press('End')
  await notes.pressSequentially(' more')
  await edit.getByTestId('transaction-submit').click()

  await expect(edit.getByRole('alert').filter({ hasText: TOO_LONG })).toBeVisible()
  await expect(edit).toBeVisible()
  expect(patches).toBe(0)
})
