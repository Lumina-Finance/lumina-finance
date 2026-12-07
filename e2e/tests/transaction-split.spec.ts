import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

import {
  asUser,
  createAccount,
  createCategory,
  createTransaction,
  findReferenceId,
  signUpUser,
  TEST_CURRENCY,
  todayInTestTimezone,
  type TestUser,
} from '../support/api'
import { chooseFromDropdown, logInViaApi, openPage } from '../support/app'
import { getTransactionRowButton } from '../support/selectors'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: the split's wiring is the same at every width

/**
 * Guards splitting a transaction in its edit window. Save waits until the parts add up to the amount
 * and sends nothing until then, the saved parts carry the categories and amounts chosen, the list then
 * shows the transaction with its parts under it, and a part's own window holds the amount, date and
 * account its split transaction decides. These catch a split saved with parts short of the amount,
 * parts saved with the wrong values or left out of the list, and a part changed or deleted apart from
 * its split
 */

type SavedPart = { id: string; category_id: string; amount: number }

async function readParts(request: APIRequestContext, user: TestUser, id: string): Promise<SavedPart[]> {
  const saved = await request.get(`${API_BASE_URL}/transactions/${id}`, { headers: asUser(user) })
  expect(saved.status()).toBe(200)
  return ((await saved.json()) as { parts: SavedPart[] }).parts
}

async function openEdit(page: Page, id: string) {
  await getTransactionRowButton(page.getByTestId(`transaction-row-${id}`)).click()
  return page.getByRole('dialog', { name: 'Edit transaction', exact: true })
}

test('splits a transaction into two parts once they add up, and lists the parts under it', async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday Chequing' })
  const gardenId = await createCategory(request, user, { name: 'Garden supplies' })
  const groceriesId = await findReferenceId(request, user, 'categories', 'Groceries')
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
  await expect(parts).toContainText('Please split the $1.00 left across the parts')
  await expect(parts.getByLabel('Part 2 amount')).toHaveAttribute('aria-invalid', 'true')
  expect(patches).toBe(0)
  expect(await readParts(request, user, id)).toEqual([])

  await parts.getByLabel('Part 2 amount').fill('40.00')
  await expect(parts).toContainText('$0.00 left to split')
  await edit.getByTestId('transaction-submit').click()
  await expect(edit).toBeHidden()

  const saved = await readParts(request, user, id)
  expect(saved.map(({ category_id, amount }) => ({ category_id, amount }))).toEqual([
    { category_id: groceriesId, amount: -8000 },
    { category_id: gardenId, amount: -4000 },
  ])
  await expect(page.getByTestId(`transaction-row-${id}`)).toContainText('Split into 2')
  for (const part of saved) await expect(page.getByTestId(`transaction-row-${part.id}`)).toBeVisible()
  await expect(page.getByTestId('split-part-line')).toHaveCount(2)
})

test("holds a part's amount, date, account and delete to its split transaction", async ({ page, request }) => {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday Chequing' })
  const gardenId = await createCategory(request, user, { name: 'Garden supplies' })
  const [groceriesId, merchantId] = await Promise.all([
    findReferenceId(request, user, 'categories', 'Groceries'),
    findReferenceId(request, user, 'merchants', 'Unknown'),
  ])
  const created = await request.post(`${API_BASE_URL}/transactions`, {
    headers: asUser(user),
    data: {
      account_id: account.id,
      dt: todayInTestTimezone(),
      category_id: groceriesId,
      merchant_id: merchantId,
      amount: -12000,
      currency: TEST_CURRENCY,
      parts: [
        { category_id: groceriesId, merchant_id: merchantId, amount: -8000 },
        { category_id: gardenId, merchant_id: merchantId, amount: -4000 },
      ],
    },
  })
  expect(created.status(), await created.text()).toBe(201)
  const id = ((await created.json()) as { id: string }).id
  const [, gardenPart] = await readParts(request, user, id)
  await logInViaApi(page, user)
  await openPage(page, '/transactions')

  const part = await openEdit(page, gardenPart.id)
  await expect(part).toContainText('Part of a split transaction')
  await expect(part.getByLabel('Amount')).toBeDisabled()
  // The date is a group of segment fields, so each segment is what the user can't change
  const dateSegments = part.getByRole('group', { name: 'Date', exact: true }).locator('input')
  await expect(dateSegments.first()).toBeVisible()
  for (const segment of await dateSegments.all()) await expect(segment).toBeDisabled()
  await expect(part.getByRole('combobox', { name: 'Account' })).toBeDisabled()
  await expect(part).toContainText('A part takes its amount, date and account from its split transaction')
  await expect(part.getByTestId('split-transaction')).toHaveCount(0)

  let deletes = 0
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'DELETE' && outgoing.url().includes('/transactions/')) deletes += 1
  })
  const remove = part.getByRole('button', { name: 'Delete' })
  await expect(remove).toHaveAttribute('aria-disabled', 'true')
  // Playwright waits on a button marked unavailable, so the press is forced to try it as a user would
  await remove.click({ force: true })
  await remove.press('Enter')
  await expect(part).toBeVisible()
  expect(deletes).toBe(0)
  expect((await readParts(request, user, id)).map((saved) => saved.id)).toContain(gardenPart.id)
})
