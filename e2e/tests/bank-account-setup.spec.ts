import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'

import { asUser, createAccount, createTransaction, daysFromTodayInTestTimezone, signUpUser, todayInTestTimezone, type TestUser } from '../support/api'
import { chooseFromDropdown, logInViaApi, openPage } from '../support/app'
import {
  addBridgeBankAccount,
  addBridgeBankLogin,
  addBridgeTransactions,
  createEmptyBridgeScenario,
  startBankImport,
  waitForReviewItems,
  WORKER_RESULT_TIMEOUT_MS,
} from '../support/bankSync'
import { NEEDS_BANK_SYNC } from '../support/bankSyncServer'
import { API_BASE_URL } from '../support/target'
import { ensureAuthenticator } from '../support/totp'

// Runs on desktop only: the table and the list hold the same rows at every size, and their stacked
// layout on a phone is a matter of looks

// Setting up an account for each bank account of a new connection in one save, then matching their
// balances in one save, against the fake SimpleFIN Bridge. Which account a row suggests, the rules on
// each answer and the amounts are covered by unit tests, and what each save writes by the server's
// tests, so the browser checks that the two flows open where they should, join up and reach the server
type ListedAccount = { id: string; name: string; account_type: string; current_balance: number }

async function listAccounts(request: APIRequestContext, user: TestUser): Promise<Map<string, ListedAccount>> {
  const response = await request.get(`${API_BASE_URL}/accounts`, { headers: asUser(user) })
  expect(response.status()).toBe(200)
  return new Map(((await response.json()) as ListedAccount[]).map((account) => [account.name, account]))
}

/** Adds a SimpleFIN connection from Settings, as the user does with a setup token */
async function connect(page: Page, setupToken: string): Promise<void> {
  await page.locator('#bank-connections').getByRole('button', { name: 'Add a connection' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a connection' })
  await chooseFromDropdown(dialog, 'Provider', /^SimpleFIN/)
  await dialog.getByLabel('Setup token', { exact: true }).fill(setupToken)
  await dialog.getByRole('button', { name: 'Connect' }).click()
  await expect(dialog).toBeHidden()
}

/** One bank account's row in the table, or one account's in the list */
function rowOf(dialog: Locator, name: string): Locator {
  return dialog.getByRole('listitem').filter({ has: dialog.page().getByText(name, { exact: true }) })
}

/** Checks that a window's footer holds one button at its left edge and the other at its right */
async function expectButtonsAtEdges(left: Locator, right: Locator) {
  // Read until it settles, since the window grows a little as it opens
  await expect.poll(() => left.evaluate((button) => {
    const footer = button.parentElement!
    return Math.abs(button.getBoundingClientRect().left - footer.getBoundingClientRect().left - parseFloat(getComputedStyle(footer).paddingLeft))
  })).toBeLessThan(1)
  await expect.poll(() => right.evaluate((button) => {
    const footer = button.parentElement!
    return Math.abs(footer.getBoundingClientRect().right - button.getBoundingClientRect().right - parseFloat(getComputedStyle(footer).paddingRight))
  })).toBeLessThan(1)
}

test('sets up every bank account of a new connection at once, after skipping it, then matches their balances', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const [user, scenario] = await Promise.all([signUpUser(request), createEmptyBridgeScenario(request)])
  await createAccount(request, user, { name: 'Everyday' })
  const northshore = await addBridgeBankLogin(request, scenario.id, 'Northshore Bank')
  const harbour = await addBridgeBankLogin(request, scenario.id, 'Harbour Bank')
  await addBridgeBankAccount(request, scenario.id, { connId: northshore, name: 'Travel Visa', currency: 'CAD' })
  const chequing = await addBridgeBankAccount(request, scenario.id, { connId: harbour, name: 'Everyday Chequing', currency: 'CAD' })
  await addBridgeBankAccount(request, scenario.id, { connId: harbour, name: 'Brokerage', currency: 'CAD' })
  await addBridgeTransactions(request, scenario.id, chequing, [
    { posted: todayInTestTimezone(), amount: '-20.00', description: 'Corner Market' },
  ])

  // Bank sync needs a second factor, and getting one ends the user's other sessions, so it comes before the sign-in
  await ensureAuthenticator(request, user)
  await logInViaApi(page, user)
  await openPage(page, '/settings#bank-connections')
  await connect(page, scenario.setupToken)

  // The table opens by itself, grouped by bank, and skipping it saves nothing
  const table = page.getByRole('dialog', { name: 'Set up accounts' })
  await expect(table.getByRole('heading', { level: 3 })).toHaveText(['Harbour Bank', 'Northshore Bank'])
  await expectButtonsAtEdges(table.getByRole('button', { name: 'Skip for now' }), table.getByRole('button', { name: /^Set up/ }))
  await table.getByRole('button', { name: 'Skip for now' }).click()
  await expect(table).toBeHidden()
  expect([...(await listAccounts(request, user)).keys()]).toEqual(['Everyday'])

  // The connection's own button brings it back
  await page.locator('#bank-connections').getByRole('button', { name: /^SimpleFIN/ }).click()
  const connection = page.getByRole('dialog', { name: 'SimpleFIN', exact: true })
  await expect(connection.getByRole('button', { name: 'Match balances' })).toHaveAttribute('aria-disabled', 'true')
  await connection.getByRole('button', { name: 'Set up accounts' }).click()

  // One dropdown says where each bank account goes: an existing account with its type, or a new one of a type
  const choiceFor = (name: string) => rowOf(table, name).getByRole('combobox', { name: /^Your account/ })
  await expect(choiceFor('Everyday Chequing')).toHaveText(/^Everyday\s*Checking$/)
  await expect(choiceFor('Travel Visa')).toHaveText('New credit card')
  await expect(choiceFor('Brokerage')).toHaveText('New investment')
  await expect(rowOf(table, 'Brokerage').getByRole('button', { name: 'Why this account will be manual' })).toBeVisible()

  // The open list shows each account's type as the closed dropdown does
  await choiceFor('Brokerage').click()
  await expect(table.getByRole('option', { name: /^Everyday/ })).toContainText('Checking')
  await table.getByRole('option', { name: 'New term deposit', exact: true }).click()

  // The start date stays in view while the accounts scroll under it
  const size = page.viewportSize()!
  await page.setViewportSize({ width: size.width, height: 600 })
  await rowOf(table, 'Travel Visa').scrollIntoViewIfNeeded()
  await expect(table.getByRole('heading', { level: 3, name: 'Harbour Bank' })).not.toBeInViewport({ ratio: 1 })
  await expect(table.getByRole('group', { name: 'Import transactions from' })).toBeInViewport({ ratio: 1 })
  await page.setViewportSize(size)
  await table.getByRole('button', { name: 'Set up 3 accounts' }).click()

  await expect(page.getByRole('status').filter({ hasText: '3 accounts set up.' })).toBeVisible()
  await expect(table).toBeHidden()
  await expect(connection.getByRole('button', { name: 'Set up accounts' })).toHaveAttribute('aria-disabled', 'true')
  await connection.getByRole('button', { name: /^Harbour Bank/ }).click()
  await expect(connection.getByRole('link', { name: /Brokerage.*Manual/ })).toBeVisible()
  const accounts = await listAccounts(request, user)
  expect([...accounts.values()].map(({ name, account_type: type, current_balance: balance }) => [name, type, balance]).sort()).toEqual([
    ['Brokerage', 'term_deposit', 10_000],
    ['Everyday', 'checking', 0],
    ['Travel Visa', 'credit_card', 0],
  ])
  const everyday = accounts.get('Everyday')!

  // Both links share one import. Matching counts the transaction waiting for review, and asks what a card's
  // positive balance means
  await startBankImport(request, user, everyday.id)
  await waitForReviewItems(request, user, everyday.id, (items) => items.length === 1)
  await connection.getByRole('button', { name: 'Match balances' }).click()
  const list = page.getByRole('dialog', { name: 'Match balances' })
  await expect(list.getByRole('button', { name: 'Match 2 balances' })).toBeVisible({ timeout: WORKER_RESULT_TIMEOUT_MS })
  await expect(rowOf(list, 'Everyday').getByRole('definition')).toHaveText(['$100.00', '$0.00', '($20.00)', '+$120.00'])
  await expectButtonsAtEdges(list.getByRole('button', { name: 'Not now' }), list.getByRole('button', { name: 'Match 2 balances' }))
  await rowOf(list, 'Travel Visa').getByRole('combobox').click()
  await list.getByRole('option', { name: 'What I owe' }).click()
  await list.getByRole('button', { name: 'Match 2 balances' }).click()

  await expect(page.getByRole('status').filter({ hasText: '2 balances matched.' })).toBeVisible()
  await expect(list).toBeHidden()
  await expect(connection.getByRole('button', { name: 'Match balances' })).toHaveAttribute('aria-disabled', 'true')
  const matched = await listAccounts(request, user)
  expect([matched.get('Everyday')!.current_balance, matched.get('Travel Visa')!.current_balance]).toEqual([12_000, -10_000])
})

/** Types the start date one part at a time, with no wait for a frame, since a paused clock draws none */
async function fillStartDate(table: Locator, iso: string): Promise<void> {
  const field = table.getByRole('group', { name: 'Import transactions from' })
  const [year, month, day] = iso.split('-')
  await field.getByRole('textbox', { name: 'Year' }).fill(year)
  await field.getByRole('textbox', { name: 'Month' }).fill(month)
  await field.getByRole('textbox', { name: 'Day' }).fill(day)
}

test('the notices wait for a typed date to settle, and a save before then sends the typed date', NEEDS_BANK_SYNC, async ({ page, request }) => {
  const [user, scenario] = await Promise.all([signUpUser(request), createEmptyBridgeScenario(request)])
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createTransaction(request, user, { accountId: account.id, date: daysFromTodayInTestTimezone(-12), amount: -1500, categoryName: 'Groceries' })
  const harbour = await addBridgeBankLogin(request, scenario.id, 'Harbour Bank')
  await addBridgeBankAccount(request, scenario.id, { connId: harbour, name: 'Everyday', currency: 'CAD' })
  await ensureAuthenticator(request, user)
  await logInViaApi(page, user)
  await openPage(page, '/settings#bank-connections')
  await connect(page, scenario.setupToken)

  const table = page.getByRole('dialog', { name: 'Set up accounts' })
  const daysLeftOut = table.getByText('leave out the days since its latest transaction')
  const importsLaterOnly = table.getByText('it will import only later transactions')
  await expect(daysLeftOut).toBeVisible()

  // Time stands still from here, so the half second passes only when the test moves it. Animations stand
  // still too, so the notices change without one
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.clock.install()
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  await fillStartDate(table, daysFromTodayInTestTimezone(-20))
  await page.clock.runFor(499)
  await expect(importsLaterOnly).toBeHidden()
  await expect(daysLeftOut).toBeVisible()
  await page.clock.runFor(1)
  await expect(importsLaterOnly).toBeVisible()

  const typed = daysFromTodayInTestTimezone(-5)
  await fillStartDate(table, typed)
  await table.getByRole('button', { name: 'Set up 1 account' }).click()
  await expect.poll(async () => {
    const link = await request.get(`${API_BASE_URL}/accounts/${account.id}/bank-link`, { headers: asUser(user) })
    return JSON.stringify(await link.json())
  }).toContain(`"requested_start":"${typed}"`)
})
