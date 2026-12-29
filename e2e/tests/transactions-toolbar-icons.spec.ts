import { expect, test, type Locator, type Page } from '@playwright/test'

import { createAccount, createTransaction, daysFromTodayInTestTimezone, signUpUser, type TestUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { ICON_ALIGNMENT_TOLERANCE_PX, ICON_LABEL_GAP_PX, measureIconBesideText } from '../support/iconBesideText'

// Runs on the desktop project only, since each test sets the width it checks itself and the other projects would
// only repeat it: 1920px for the desktop toolbar, 480px for a wide phone's selection row, 390px for a phone, and a
// window that goes from 1920px to 390px and back

// A glass button draws its icon 8px from its word and centred on the capitals, measured from the drawing since
// each icon is drawn smaller than its box by an amount of its own. A square button, a phone's, keeps its icon
// in the middle of the button

async function expectIconBesideWord(button: Locator, what: string) {
  const { gap, offCentre } = await measureIconBesideText(button.locator('svg').first(), button, 'before')
  expect(Math.abs(gap - ICON_LABEL_GAP_PX), `${what}: gap ${gap}`).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
  expect(Math.abs(offCentre), `${what}: off centre ${offCentre}`).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
}

/** How far the drawn icon is from where it belongs beside the word, for a button whose word has just changed */
async function gapOffTarget(button: Locator) {
  return Math.abs((await measureIconBesideText(button.locator('svg').first(), button, 'before')).gap - ICON_LABEL_GAP_PX)
}

/**
 * Waits until a button whose word has just changed holds one icon placed beside its word. The layer of the old word
 * leaves as the layer of the new one arrives and each draws its own icon until the leaving one is removed, so an
 * icon measured sooner may be the one about to be removed
 */
async function waitForIconBesideWord(button: Locator) {
  await expect(button.locator('svg')).toHaveCount(1)
  await expect.poll(() => gapOffTarget(button)).toBeLessThanOrEqual(ICON_ALIGNMENT_TOLERANCE_PX)
}

/** How far the middle of a square button's icon sits from the middle of the button */
async function iconOffButtonMiddle(button: Locator) {
  return button.evaluate((node) => {
    const icon = node.querySelector('svg')!.getBoundingClientRect()
    const box = node.getBoundingClientRect()
    return Math.hypot((icon.left + icon.right) / 2 - (box.left + box.right) / 2, (icon.top + icon.bottom) / 2 - (box.top + box.bottom) / 2)
  })
}

async function seed(request: Parameters<typeof signUpUser>[0]): Promise<TestUser> {
  const user = await signUpUser(request)
  const account = await createAccount(request, user, { name: 'Everyday' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -4250, date: daysFromTodayInTestTimezone(0), notes: 'Coffee today' })
  await createTransaction(request, user, { accountId: account.id, categoryName: 'Groceries', amount: -9000, date: daysFromTodayInTestTimezone(-3), notes: 'Bread' })
  return user
}

async function openList(page: Page, user: TestUser) {
  await logInViaApi(page, user)
  await openPage(page, '/transactions')
  await expect(page.getByTestId(/^transaction-row-/)).toHaveCount(2)
}

test("draws each button's icon beside the filters 8px from its word on a desktop", async ({ page, request }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await openList(page, await seed(request))

  await expectIconBesideWord(page.getByRole('button', { name: 'Select transactions', exact: true }), 'Select')
  await expectIconBesideWord(page.getByRole('button', { name: 'Import transactions', exact: true }), 'Import')
  await expectIconBesideWord(page.getByRole('button', { name: 'Export all', exact: true }), 'Export all')
  await expectIconBesideWord(page.getByRole('button', { name: 'Add transaction', exact: true }), 'Add transaction')
  await expectIconBesideWord(page.getByRole('button', { name: 'Transaction filters', exact: true }), 'Filters')
})

test("draws the icon of a property's Update value 8px from its words on a desktop", async ({ page, request }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  const user = await signUpUser(request)
  const house = await createAccount(request, user, { name: 'House', accountType: 'property', startingBalance: 65_000_000 })
  await logInViaApi(page, user)
  await openPage(page, `/accounts/${house.id}`)

  await expectIconBesideWord(page.getByRole('button', { name: 'Update value', exact: true }), 'Update value')
})

/** The room between what a button draws and each of its sides,from its icon's box to its word's last letter */
async function roomAtSides(button: Locator) {
  return button.evaluate((node) => {
    const box = node.getBoundingClientRect()
    const range = document.createRange()
    range.selectNodeContents(document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode()!)
    return {
      left: node.querySelector('svg')!.getBoundingClientRect().left - box.left,
      right: box.right - range.getBoundingClientRect().right,
      width: box.width,
    }
  })
}

test('leaves the same room at both sides of Select, and of Done in its place, on a desktop', async ({ page, request }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await openList(page, await seed(request))

  const select = page.getByRole('button', { name: 'Select transactions', exact: true })
  await waitForIconBesideWord(select)
  const browsing = await roomAtSides(select)
  expect(Math.abs(browsing.left - browsing.right), `Select: ${JSON.stringify(browsing)}`).toBeLessThanOrEqual(0.5)

  await select.click()
  const done = page.getByRole('button', { name: 'Stop selecting transactions', exact: true })
  await expect(done).toHaveText(/^Done/)
  await expect.poll(async () => {
    const { left, right } = await roomAtSides(done)
    return Math.abs(left - right)
  }).toBeLessThanOrEqual(0.5)

  // Done takes Select's width, so the row beside it stays where it is
  expect(Math.abs((await roomAtSides(done)).width - browsing.width)).toBeLessThanOrEqual(0.5)
})

test("keeps Export's icon 8px from its word as the word changes on a desktop", async ({ page, request }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await openList(page, await seed(request))

  const field = page.getByPlaceholder('Search transactions...', { exact: true })
  await field.fill('Coffee')
  await field.press('Enter')
  const filtered = page.getByRole('button', { name: 'Export filtered', exact: true })
  await expect(filtered).toBeVisible()
  // The width eases to the new word, and the icon is measured once the word is on show
  await waitForIconBesideWord(filtered)
  await expectIconBesideWord(filtered, 'Export filtered')
})

test("draws each of a selection's buttons 8px from its word on a desktop", async ({ page, request }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await openList(page, await seed(request))

  await page.getByRole('button', { name: 'Select transactions', exact: true }).click()
  await page.getByRole('checkbox', { name: /^Select .+ on / }).first().check()
  await expectIconBesideWord(page.getByRole('button', { name: 'Stop selecting transactions', exact: true }), 'Done')
  await expectIconBesideWord(page.getByRole('button', { name: 'Edit the selected transactions', exact: true }), 'Edit')
  await expectIconBesideWord(page.getByRole('button', { name: 'Delete the selected transactions', exact: true }), 'Delete')
  // Ticking a row changes Export's word, so the icon is measured once the new word is on show
  const exportSelected = page.getByRole('button', { name: 'Export selected', exact: true })
  await waitForIconBesideWord(exportSelected)
  await expectIconBesideWord(exportSelected, 'Export selected')
})

test('draws the icon of the selection row\'s buttons 8px from their words on a wide phone', async ({ page, request }) => {
  await page.setViewportSize({ width: 480, height: 900 })
  await openList(page, await seed(request))

  await page.getByRole('button', { name: 'Select transactions', exact: true }).click()
  await page.getByRole('checkbox', { name: /^Select .+ on / }).first().check()
  await expectIconBesideWord(page.getByRole('button', { name: 'Filters', exact: true }), 'Filters')
  await expectIconBesideWord(page.getByRole('button', { name: 'Stop selecting transactions', exact: true }), 'Done')
  await expectIconBesideWord(page.getByRole('button', { name: 'Edit the selected transactions', exact: true }), 'Edit')
})

test('keeps the icon where it belongs as the window narrows to a phone and widens again', async ({ page, request }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await openList(page, await seed(request))
  const exportAll = page.getByRole('button', { name: 'Export all', exact: true })
  await expectIconBesideWord(exportAll, 'Export all on a desktop')

  // The word goes, and the icon is the button's only content and stands in its middle
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(() => iconOffButtonMiddle(exportAll)).toBeLessThanOrEqual(0.5)

  // The mobile filters bar draws its icon beside the word "Filters"
  await expectIconBesideWord(page.getByRole('button', { name: /^Filters/ }).first(), 'Filters on a phone')

  // The word returns, and the icon is 8px from it again
  await page.setViewportSize({ width: 1920, height: 1080 })
  await waitForIconBesideWord(exportAll)
  await expectIconBesideWord(exportAll, 'Export all on a desktop again')
})

test('keeps the icon in the middle of each square button on a phone', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openList(page, await seed(request))

  for (const name of ['Select transactions', 'Import transactions', 'Export all', 'Add transaction']) {
    const button = page.getByRole('button', { name, exact: true })
    expect(await iconOffButtonMiddle(button), `${name}: the icon's distance from the middle`).toBeLessThanOrEqual(0.5)
  }
})
