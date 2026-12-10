import { expect, test, type Page } from '@playwright/test'

import { createAccount, signUpUser, type TestUser } from '../support/api'
import { logInViaApi, openPage } from '../support/app'
import { AT_EVERY_SIZE } from '../support/sizes'

// Runs at every size: the choice opens a dialog that fills the screen on a phone, and the widget header
// carries its button at every width

const CHOOSE_BUTTON = 'Choose credit accounts'
const EMPTY_STATE_BUTTON = 'Choose a credit account'

/**
 * The dashboard's content, which a fresh user's other widgets leave without any percentage, so a
 * percentage found in it is the credit widget's
 */
function dashboardContent(page: Page) {
  return page.getByRole('main')
}

/** Create a credit card in the test currency with an amount used and a limit, in minor units */
async function createCard(request: Parameters<typeof createAccount>[0], user: TestUser, name: string, used: number, limit: number) {
  return createAccount(request, user, {
    name,
    accountKind: 'revolving',
    accountType: 'credit_card',
    startingBalance: -used,
    creditLimit: limit,
  })
}

/** Open the chooser from the widget header and return its dialog */
async function openChooser(page: Page, from: 'header' | 'empty state' = 'header') {
  await page.getByRole('button', { name: from === 'header' ? CHOOSE_BUTTON : EMPTY_STATE_BUTTON }).click()
  return page.getByRole('dialog', { name: 'Credit utilization' })
}

test('leaves a card out of the credit widget by keyboard, keeps the choice on a fresh load, and counts a later card', AT_EVERY_SIZE, async ({ page, request }) => {
  const user = await signUpUser(request)
  await createCard(request, user, 'Card A', 50_000, 500_000)
  await createCard(request, user, 'Card B', 150_000, 200_000)

  await logInViaApi(page, user)
  await openPage(page, '/dashboard')

  // Both cards count at first: 2,000 used of 7,000 is about 29%
  await expect(dashboardContent(page)).toContainText('29%')

  const dialog = await openChooser(page)
  const cardB = dialog.getByRole('checkbox', { name: 'Card B' })
  await expect(dialog.getByRole('checkbox', { name: 'Card A' })).toHaveAttribute('aria-checked', 'true')
  await expect(cardB).toHaveAttribute('aria-checked', 'true')

  // The dialogue puts focus in its search a frame after it opens, so Card B is focused only once that has happened,
  // or the search takes focus back and the Space is typed into it
  await expect(dialog.getByPlaceholder('Search accounts')).toBeFocused()
  await cardB.focus()
  await expect(cardB).toBeFocused()
  await page.keyboard.press('Space')
  await expect(cardB).toHaveAttribute('aria-checked', 'false')
  await dialog.getByRole('button', { name: 'Save' }).click()

  // Only Card A is left: 500 used of 5,000 is 10%
  await expect(dialog).toBeHidden()
  await expect(dashboardContent(page)).toContainText('10%')

  // A fresh load stands in for opening the dashboard on another device, and a card added since counts
  await createCard(request, user, 'Card C', 100_000, 100_000)
  await openPage(page, '/dashboard')
  const reopened = await openChooser(page)
  await expect(reopened.getByRole('checkbox', { name: 'Card A' })).toHaveAttribute('aria-checked', 'true')
  await expect(reopened.getByRole('checkbox', { name: 'Card B' })).toHaveAttribute('aria-checked', 'false')
  await expect(reopened.getByRole('checkbox', { name: 'Card C' })).toHaveAttribute('aria-checked', 'true')
})

test('shows its own empty state once every card is left out, and brings a card back from the chooser', AT_EVERY_SIZE, async ({ page, request }) => {
  const user = await signUpUser(request)
  await createCard(request, user, 'Card A', 50_000, 500_000)
  await createCard(request, user, 'Card B', 150_000, 200_000)

  await logInViaApi(page, user)
  await openPage(page, '/dashboard')
  const dialog = await openChooser(page)
  await dialog.getByRole('checkbox', { name: 'Card A' }).click()
  await dialog.getByRole('checkbox', { name: 'Card B' }).click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()

  // The choice is on the server, so a fresh load shows the same state with the way back still in the header
  await openPage(page, '/dashboard')
  await expect(page.getByText('No accounts selected')).toBeVisible()
  await expect(page.getByText('Choose a credit account to get started')).toBeVisible()
  await expect(page.getByText('No credit accounts')).toBeHidden()

  // The empty state's own button opens the same chooser as the header's
  const reopened = await openChooser(page, 'empty state')
  await reopened.getByRole('checkbox', { name: 'Card B' }).click()
  await reopened.getByRole('button', { name: 'Save' }).click()
  await expect(reopened).toBeHidden()

  // Card B alone is 1,500 used of 2,000
  await expect(dashboardContent(page)).toContainText('75%')
  await expect(page.getByText('No accounts selected')).toBeHidden()
})

test('keeps the chooser its height while a search matches no card', async ({ page, request }) => {
  const user = await signUpUser(request)
  for (const name of ['Card A', 'Card B', 'Card C']) await createCard(request, user, name, 50_000, 500_000)

  await logInViaApi(page, user)
  await openPage(page, '/dashboard')
  const dialog = await openChooser(page)
  await expect(dialog.getByRole('checkbox', { name: 'Card C' })).toBeVisible()
  // The layout height, which the dialog's entrance scaling does not change
  const heightOf = () => dialog.evaluate((panel) => (panel as HTMLElement).offsetHeight)
  // The chooser holds the height of its full list once the page has drawn the list. A search sent before
  // that shrinks the list with nothing yet held. A person cannot type fast enough to do that, so the search
  // waits for the hold. Without the hold in the app this wait is the step that times out
  const listBox = dialog.locator('[style*="min-height"]')
  await expect.poll(() => listBox.evaluate((box) => parseFloat((box as HTMLElement).style.minHeight) >= (box as HTMLElement).offsetHeight)).toBe(true)
  const full = await heightOf()
  expect(full).toBeGreaterThan(300)

  await dialog.getByPlaceholder('Search accounts').fill('zzzz')
  await expect(dialog.getByText('No matches')).toBeVisible()
  await expect.poll(heightOf).toBe(full)
})

test('cuts a long card name off inside the chooser instead of widening it past its panel', AT_EVERY_SIZE, async ({ page, request }) => {
  const user = await signUpUser(request)
  const longName = 'A card named for the whole product design and research team across all travel and events in a very long year'
  await createCard(request, user, longName, 50_000, 500_000)

  await logInViaApi(page, user)
  await openPage(page, '/dashboard')
  const dialog = await openChooser(page)
  await expect(dialog.getByRole('checkbox', { name: longName })).toBeVisible()

  // A row that sized itself to its text would push the panel's content wider than the panel and scroll its rail away
  const overflow = await dialog.evaluate((panel) => ({ width: panel.scrollWidth - panel.clientWidth, left: panel.scrollLeft }))
  expect(overflow).toEqual({ width: 0, left: 0 })
})

test('changes the name of a chooser row to its new colour and leaves the type line as it was', async ({ page, request }) => {
  const user = await signUpUser(request)
  await createCard(request, user, 'Card A', 50_000, 500_000)

  await logInViaApi(page, user)
  await openPage(page, '/dashboard')
  const dialog = await openChooser(page)
  const row = dialog.getByRole('checkbox', { name: 'Card A' })
  await expect(row).toBeVisible()

  // The colours of the name line and the type line once they have read the same on five reads in a row
  const settledColours = async () => {
    let last = ''
    let reads = 0
    await expect
      .poll(
        async () => {
          const now = JSON.stringify(await row.evaluate((button) => [...button.querySelectorAll('span > span')].map((line) => getComputedStyle(line).color)))
          reads = now === last ? reads + 1 : 0
          last = now
          return reads
        },
        { intervals: [100] },
      )
      .toBeGreaterThanOrEqual(5)
    return JSON.parse(last) as string[]
  }

  // The card starts selected, so the first click deselects it and the second selects it again
  await expect(row).toHaveAttribute('aria-checked', 'true')
  const [selectedName, selectedType] = await settledColours()
  await row.click()
  await page.mouse.move(0, 0)
  await expect(row).toHaveAttribute('aria-checked', 'false')
  const [unselectedName, unselectedType] = await settledColours()
  expect(unselectedName, 'the name takes its new colour').not.toBe(selectedName)
  expect(unselectedType, 'the type line stays as it was').toBe(selectedType)

  await row.click()
  await page.mouse.move(0, 0)
  await expect(row).toHaveAttribute('aria-checked', 'true')
  expect(await settledColours()).toEqual([selectedName, selectedType])
})

test('says no credit accounts when the user has no credit card', async ({ page, request }) => {
  const user = await signUpUser(request)
  await logInViaApi(page, user)
  await openPage(page, '/dashboard')

  await expect(page.getByText('No credit accounts', { exact: true })).toBeVisible()
  await expect(page.getByText('No credit limit set', { exact: true })).toHaveCount(0)
})

test('says no credit limit is set when the counted card has none', async ({ page, request }) => {
  const user = await signUpUser(request)
  await createCard(request, user, 'Card A', 0, 0)
  await logInViaApi(page, user)
  await openPage(page, '/dashboard')

  await expect(page.getByText('No credit limit set', { exact: true })).toBeVisible()
  await expect(page.getByText('No credit accounts', { exact: true })).toHaveCount(0)
})

test('says a rate is missing when the only counted card has a limit that could not be converted', async ({ page, request }) => {
  const user = await signUpUser(request)
  await createCard(request, user, 'Card A', 0, 500_000)

  // The suite has no way to make the server find no rate, so the response is the server's own with the
  // total it would give and the status it would report when the card's limit has no rate to convert it
  await page.route(/\/dashboard\/credit-utilization$/, async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    await route.fulfill({
      response,
      json: { ...body, credit_limit_total: 0, fx_status: { state: 'unavailable', missing_pairs: [{ base: 'USD', quote: 'CAD' }] } },
    })
  })
  await logInViaApi(page, user)
  await openPage(page, '/dashboard')

  await expect(page.getByText('An exchange rate is missing for USD/CAD', { exact: true })).toBeVisible()
  await expect(page.getByText('No credit accounts', { exact: true })).toHaveCount(0)
  await expect(page.getByText('No credit limit set', { exact: true })).toHaveCount(0)
})

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`keeps every digit of the credit amount inside the widget with ${reducedMotion} motion`, async ({ page, request }) => {
    const user = await signUpUser(request, { baseCurrency: 'USD' })
    await createAccount(request, user, {
      name: 'Card A',
      accountKind: 'revolving',
      accountType: 'credit_card',
      currency: 'USD',
      startingBalance: -320_000,
      creditLimit: 800_000,
    })
    await page.emulateMedia({ reducedMotion })
    await logInViaApi(page, user)

    // A wide desktop, a tablet and a phone, where the amount's column is narrow enough to cut a digit
    for (const width of [1920, 768, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await openPage(page, '/dashboard')
      const amount = page.getByTestId('credit-amount')
      await expect(amount).toContainText('US$3,200.00')

      // The amount's box animates its width, so poll until it has settled. It must then be as wide as
      // its whole text, which a range over the text measures, and end inside the row the widget draws it in
      await expect.poll(() => amount.evaluate((paragraph) => {
        const range = document.createRange()
        range.selectNodeContents(paragraph)
        const textRight = range.getBoundingClientRect().right
        const boxRight = paragraph.firstElementChild!.getBoundingClientRect().right
        const rowRight = paragraph.closest('[data-testid="credit-row"]')!.getBoundingClientRect().right
        return boxRight >= textRight - 0.5 && textRight <= rowRight + 0.5
      }), `amount at ${width}`).toBe(true)
    }
  })
}
