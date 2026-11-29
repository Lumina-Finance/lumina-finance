import { expect, test, type APIRequestContext } from '@playwright/test'

import { asUser, countLedgerTransactions, createCategory, listLedgerTransactions, signUpUser, type TestUser } from '../support/api'
import { chooseFromDropdown, commitImport, logInViaApi, openPage } from '../support/app'
import { reviewBlock } from '../support/bankSync'
import { statementFile } from '../support/ofx'
import { API_BASE_URL } from '../support/target'

// Runs on desktop only: where the rows wait and what a press does are the same at every size

// Two rows name the cafe a rule gives a merchant and a category. The third names a merchant no rule covers
const CSV = [
  'Date,Amount,Merchant,Account',
  '2024-03-15,-12.50,Corner Cafe,Holiday fund',
  '2024-03-16,-8.00,Corner Cafe,Holiday fund',
  '2024-03-17,-30.00,Market,Holiday fund',
].join('\n')

async function createNamed(request: APIRequestContext, user: TestUser, path: string, data: Record<string, unknown>) {
  const response = await request.post(`${API_BASE_URL}/${path}`, { headers: asUser(user), data })
  expect(response.status()).toBe(201)
  return ((await response.json()) as { id: string }).id
}

test('Apply rules myself leaves imported rows waiting for review until the rules are applied and a row is added', async ({
  page,
  request,
}) => {
  const user = await signUpUser(request)
  const merchantId = await createNamed(request, user, 'merchants', { name: 'Cafe' })
  const categoryId = await createCategory(request, user, { name: 'Coffee shops' })
  await createNamed(request, user, 'import-rules', {
    name: 'Coffee',
    match: 'all',
    tag_ids: [],
    conditions: [{ kind: 'condition', attribute: 'description', operator: 'contains', value: 'Cafe' }],
    merchant_id: merchantId,
    category_id: categoryId,
  })
  await logInViaApi(page, user)

  await test.step('choosing Apply rules myself saves as it is chosen', async () => {
    await openPage(page, '/settings#import-rules')
    const mine = page.getByRole('radio', { name: /Apply rules myself/ })
    await expect(page.getByRole('radio', { name: /Apply rules automatically/ })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('radiogroup', { name: 'When rules apply' })).toBeVisible()
    const chosen = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.ok())
    await mine.click()
    await chosen
    await expect(mine).toHaveAttribute('aria-checked', 'true')
    // The section has no save button, so a message says the choice saved
    await expect(page.getByText('Import rules setting saved.', { exact: true })).toBeVisible()

    // The arrow keys choose too, and focus stays on the chosen card while each choice saves
    const automatic = page.getByRole('radio', { name: /Apply rules automatically/ })
    await page.getByText('Import rules setting saved.', { exact: true }).evaluate((message) => message.setAttribute('data-first-save', ''))
    const saved = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.ok())
    await page.keyboard.press('ArrowDown')
    await saved
    await expect(automatic).toHaveAttribute('aria-checked', 'true')
    await expect(automatic).toBeFocused()
    // A second save while the first message shows replaces it with a message of its own, so the corner visibly answers
    await expect(page.locator('[data-first-save]')).toHaveCount(0)
    await expect(page.getByText('Import rules setting saved.', { exact: true })).toBeVisible()
    const savedBack = page.waitForResponse((response) => response.request().method() === 'PATCH' && response.ok())
    await page.keyboard.press('ArrowUp')
    await savedBack
    await expect(mine).toHaveAttribute('aria-checked', 'true')
    await expect(mine).toBeFocused()
    await page.reload()
    await expect(page.getByRole('radio', { name: /Apply rules myself/ })).toHaveAttribute('aria-checked', 'true')
  })

  await test.step('the import says its rows wait and writes none to the ledger', async () => {
    await openPage(page, '/settings/imports')
    const upload = page.locator('input[type="file"][accept=".csv,text/csv"]')
    await expect(upload).toBeEnabled()
    await upload.setInputFiles({ name: 'rules.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) })
    await expect(page.getByRole('combobox', { name: 'Existing account Holiday fund', exact: true })).toContainText('Create new account')
    const body = page.locator('body')
    await chooseFromDropdown(body, 'Type Holiday fund', /^Savings$/)
    await chooseFromDropdown(body, 'Currency Holiday fund', /^CAD/)

    // The rules do nothing to a file on manual, so the preview lists none of them
    await expect(page.getByText('The rule "Coffee" changed 2 rows.', { exact: true })).toHaveCount(0)
    // Nor does a rule's merchant stand in for the file's, so the merchant step asks about every name
    await expect(page.getByRole('combobox', { name: 'Merchant Corner Cafe', exact: true })).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Merchant Market', exact: true })).toBeVisible()
    await expect(page.getByText(/isn't listed: the rule/)).toHaveCount(0)

    await commitImport(page)
    const summary = page
      .getByRole('dialog')
      .getByText('3 transactions waiting for review · 1 account created · 0 categories created', { exact: true })
    await expect(summary).toBeVisible()
    // The centre dots already part the counts, so at desktop width the summary stays on one line
    const lines = await summary.evaluate((element) => element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight))
    expect(lines).toBeLessThan(1.5)
    // On a phone each count takes a line of its own, without its dot
    const desktopSize = page.viewportSize()
    await page.setViewportSize({ width: 390, height: 844 })
    const dialog = page.getByRole('dialog')
    await expect(summary).toBeVisible()
    const tops: number[] = []
    for (const count of ['3 transactions waiting for review', '1 account created', '0 categories created']) {
      const line = dialog.getByText(count, { exact: true })
      await expect(line).toBeVisible()
      tops.push((await line.boundingBox())!.y)
    }
    expect(tops[1]).toBeGreaterThan(tops[0])
    expect(tops[2]).toBeGreaterThan(tops[1])
    const dots = dialog.getByText('·', { exact: true })
    await expect(dots).toHaveCount(2)
    for (const dot of await dots.all()) await expect(dot).toBeHidden()
    if (desktopSize) await page.setViewportSize(desktopSize)
    expect(await countLedgerTransactions(request, user)).toBe(0)
  })

  await test.step('the rows wait beside bank items with only what the file gave', async () => {
    await openPage(page, '/transactions')
    const block = reviewBlock(page)
    await expect(block.getByRole('button', { name: /Corner Cafe/ })).toHaveCount(2)
    await expect(block.getByRole('button', { name: /Market/ })).toHaveCount(1)
    await expect(block.getByRole('button', { name: 'Apply rules', exact: true })).toBeVisible()
    await expect(block.getByText("Some items here haven't been through your current import rules.", { exact: true })).toBeVisible()
    await expect(block.getByText('Your import rules changed after these items arrived.')).toHaveCount(0)
  })

  await test.step('Apply rules fills the rows the rules match', async () => {
    const block = reviewBlock(page)
    await block.getByRole('button', { name: 'Apply rules', exact: true }).focus()
    await page.keyboard.press('Enter')
    await expect(block.getByRole('button', { name: 'Apply rules', exact: true })).toHaveCount(0)
    // The link leaves with the offer, so focus moves to the block's title rather than the page
    await expect(block.getByRole('heading', { name: /Waiting for review/ })).toBeFocused()
    await expect(block.getByText('Coffee shops').first()).toBeVisible()
  })

  await test.step('adding a filled row writes it to the ledger and leaves the others waiting', async () => {
    const block = reviewBlock(page)
    // A row the rules filled reads with its rule's merchant and category in place of the file's text
    await block.getByRole('button', { name: /Coffee shops/ }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Review imported transaction' })
    await expect(dialog.getByText('Filled in by Coffee').first()).toBeVisible()
    await dialog.getByRole('button', { name: 'Add to ledger', exact: true }).click()
    await expect(dialog).toBeHidden()

    expect(await countLedgerTransactions(request, user)).toBe(1)
    const [added] = await listLedgerTransactions(request, user)
    expect(added.merchant_name).toBe('Cafe')
    expect(added.category_id).toBe(categoryId)
    await expect(block.getByRole('button', { name: /Coffee shops/ })).toHaveCount(1)
    await expect(block.getByRole('button', { name: /Market/ })).toHaveCount(1)
  })
})

// A statement's preview on manual shows what the statement gives, never a rule's merchant
test('Apply rules myself keeps a rule out of a statement import preview', async ({ page, request }) => {
  const user = await signUpUser(request)
  const merchantId = await createNamed(request, user, 'merchants', { name: 'Supplier' })
  await createNamed(request, user, 'import-rules', {
    name: 'Supplies',
    match: 'all',
    tag_ids: [],
    conditions: [{ kind: 'condition', attribute: 'description', operator: 'contains', value: 'Hardware' }],
    merchant_id: merchantId,
  })
  const mode = await request.patch(`${API_BASE_URL}/me`, { headers: asUser(user), data: { import_rules_mode: 'manual' } })
  expect(mode.status()).toBe(200)
  await logInViaApi(page, user)

  await openPage(page, '/settings/imports')
  await chooseFromDropdown(page.locator('body'), 'Data source', 'OFX/QFX')
  const upload = page.locator('input[type="file"][accept*=".ofx"]')
  await expect(upload).toBeEnabled()
  await upload.setInputFiles(statementFile('statement.qfx', [{ posted: '20240201120000', amount: '-20.00', fitId: 'H1', name: 'Hardware' }]))

  const steps = page.getByRole('region', { name: 'Import steps' })
  await expect(steps.getByText('Hardware').first()).toBeVisible()
  await expect(steps.getByText('Supplier')).toHaveCount(0)
})
