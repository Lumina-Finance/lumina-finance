import { expect, test, type Page } from '@playwright/test'

import { asUser, createAccount, createCategory, createTransaction, signUpUser } from '../support/api'
import { chooseFromDropdown, logInViaApi, openPage } from '../support/app'
import { getTransactionRowButton } from '../support/selectors'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the split's wiring is the same at every width

/**
 * Guards splitting a transaction in its edit window. Save waits until the parts add up to the amount,
 * the list then shows the transaction with its parts under it, and a part's own window holds the
 * amount, date and account its split transaction decides. These catch a split saved with parts short of
 * the amount, parts the list leaves out, and a part whose amount can be changed apart from its split
 */

async function openEdit(page: Page, id: string) {
  await getTransactionRowButton(page.getByTestId(`transaction-row-${id}`)).click()
  return page.getByRole('dialog', { name: 'Edit transaction', exact: true })
}

test('splits a transaction into two parts once they add up, and lists the parts under it', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday Chequing' })
  await createCategory(request, user, { name: 'Garden supplies' })
  const id = await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -12000 })
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  const edit = await openEdit(page, id)
  await edit.getByTestId('split-transaction').click()
  const parts = edit.getByRole('group', { name: 'Parts' })
  await expect(parts.getByLabel('Part 1 amount')).toHaveValue('120.00')

  await parts.getByLabel('Part 1 amount').fill('80.00')
  await chooseFromDropdown(parts, 'Part 2 category', 'Garden supplies')
  await parts.getByLabel('Part 2 amount').fill('39.00')
  await expect(parts).toContainText('$1.00 left to split')
  let patches = 0
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'PATCH' && outgoing.url().includes(`/transactions/${id}`)) patches += 1
  })
  await edit.getByTestId('transaction-submit').click()
  await expect(parts).toBeFocused()
  expect(patches).toBe(0)

  await parts.getByLabel('Part 2 amount').fill('40.00')
  await expect(parts).toContainText('The parts add up to the amount')
  await edit.getByTestId('transaction-submit').click()
  await expect(edit).toBeHidden()

  const row = page.getByTestId(`transaction-row-${id}`)
  await expect(row).toContainText('Split into 2')
  await expect(page.getByTestId('split-part-line')).toHaveCount(2)
})

test("holds a part's amount, date and account, and its delete, to its split transaction", async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday Chequing' })
  await createCategory(request, user, { name: 'Garden supplies' })
  const id = await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -12000 })
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  const edit = await openEdit(page, id)
  await edit.getByTestId('split-transaction').click()
  const parts = edit.getByRole('group', { name: 'Parts' })
  await parts.getByLabel('Part 1 amount').fill('80.00')
  await chooseFromDropdown(parts, 'Part 2 category', 'Garden supplies')
  await parts.getByLabel('Part 2 amount').fill('40.00')
  await edit.getByTestId('transaction-submit').click()
  await expect(edit).toBeHidden()

  const saved = await request.get(`${API_BASE_URL}/transactions/${id}`, { headers: asUser(user) })
  const savedParts = ((await saved.json()) as { parts: { id: string }[] }).parts
  await getTransactionRowButton(page.getByTestId(`transaction-row-${savedParts[1].id}`)).click()
  const part = page.getByRole('dialog', { name: 'Edit transaction', exact: true })
  await expect(part).toContainText('Part of a split transaction')
  await expect(part.getByLabel('Amount')).toBeDisabled()
  await expect(part).toContainText("A part takes its amount, date and account from its split transaction")
  await expect(part.getByTestId('split-transaction')).toHaveCount(0)
  await expect(part.getByRole('button', { name: 'Delete' })).toHaveAttribute('aria-disabled', 'true')
})
