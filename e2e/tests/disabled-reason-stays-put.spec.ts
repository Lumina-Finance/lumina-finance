import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'

import { createMonthlyBudget, signUpUser } from '../support/api'
import { logInViaApi, nextFrame, openPage, readSettledBox } from '../support/app'

// Runs on desktop only: each test sets the size it checks itself. The reason of a held-back button, shown by
// a hover, rests where the hover put it when a click, Enter or keyboard focus follows, as one copy. One shown
// again after the last one has gone rests at its new place. A tap on a touch screen still places it beside
// the button

const SIZES = [
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
]

const SAME_PLACE_PX = 0.5

type Box = { x: number; y: number; width: number; height: number }

/** Opens the edit window of a one-off budget too old to repeat, so its Recurring option is held back */
async function openHeldBackRecurring(page: Page, request: APIRequestContext) {
  const user = await signUpUser(request)
  const id = await createMonthlyBudget(request, user, {
    name: 'Old one-off',
    categoryNames: ['Groceries'],
    overallLimit: 50_000,
    periodStart: '1900-01-01',
    recurs: false,
  })
  await logInViaApi(page, user)
  await openPage(page, '/budgets')
  await page.getByTestId(`budget-card-${id}`).click()
  await page.getByRole('dialog', { name: 'Old one-off', exact: true }).getByRole('button', { name: 'Edit', exact: true }).click()
  const edit = page.getByRole('dialog', { name: 'Edit budget', exact: true })
  const recurring = edit.getByRole('button', { name: 'Recurring', exact: true })
  await expect(recurring).toHaveAttribute('aria-disabled', 'true')
  return { recurring, once: edit.getByRole('button', { name: 'Once', exact: true }) }
}

/** How many reasons show at all, and the opacity and box of the first one's card */
async function readReason(page: Page) {
  return page.evaluate(() => {
    const shown = [...document.querySelectorAll('[data-testid="disabled-reason-tooltip"]')].filter(
      (tooltip) => Number(getComputedStyle(tooltip).opacity) > 0,
    )
    const card = shown[0]?.querySelector('.app-cursor-tooltip-flip')
    const box = card?.getBoundingClientRect()
    return {
      shown: shown.length,
      opacity: shown[0] ? Number(getComputedStyle(shown[0]).opacity) : 0,
      panel: box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null,
    }
  })
}

/** Waits until exactly one reason is fully drawn and has kept its place across two reads, then returns its box */
async function waitForRest(page: Page): Promise<Box> {
  let last = ''
  let rest: Box | null = null
  await expect
    .poll(
      async () => {
        const now = await readReason(page)
        const isResting = now.shown === 1 && now.opacity === 1 && JSON.stringify(now.panel) === last
        last = JSON.stringify(now.panel)
        if (isResting) rest = now.panel
        return isResting
      },
      { intervals: [100] },
    )
    .toBe(true)
  return rest!
}

/** Moves the pointer to the middle of the control from outside the control, as a user reaching for it does */
async function hoverMiddleOf(page: Page, control: Locator) {
  await page.mouse.move(1, 1)
  const box = (await control.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 })
}

function isAt(panel: Box, place: Box) {
  return Math.abs(panel.x - place.x) <= SAME_PLACE_PX && Math.abs(panel.y - place.y) <= SAME_PLACE_PX
}

/** Hovers the option to rest, runs `press`, and expects the one reason to rest in the place the hover put it */
async function expectStaysAfter(page: Page, request: APIRequestContext, press: (option: Locator, other: Locator) => Promise<void>) {
  const { recurring, once } = await openHeldBackRecurring(page, request)
  for (const size of SIZES) {
    await page.setViewportSize(size)
    // One key press makes a focus that follows count as the keyboard's, as a Tab onto the option would
    await page.keyboard.press('Tab')
    await page.mouse.move(1, 1)
    await hoverMiddleOf(page, recurring)
    const place = await waitForRest(page)

    await press(recurring, once)
    // A reason shown again moves, if it moves at all, from the next frame on
    await nextFrame(page)
    const after = await waitForRest(page)
    expect(isAt(after, place), `the reason rests where the hover put it at ${size.width} wide`).toBe(true)
    await page.mouse.move(1, 1)
    await recurring.evaluate((node) => node.blur())
  }
}

test('keeps the reason where the hover put it when Enter follows', async ({ page, request }) => {
  await expectStaysAfter(page, request, async (recurring) => {
    // A click only focuses the option, and Enter on the focused option is the press that shows the reason again
    await page.mouse.down()
    await page.mouse.up()
    await expect(recurring).toBeFocused()
    await recurring.press('Enter')
  })
})

test('keeps the reason where the hover put it when a click follows', async ({ page, request }) => {
  await expectStaysAfter(page, request, async () => {
    await page.mouse.down()
    await page.mouse.up()
  })
})

test('keeps the reason where the hover put it when focus arrives while the pointer stays on the option', async ({ page, request }) => {
  await expectStaysAfter(page, request, async (recurring) => {
    await recurring.focus()
    await expect(recurring).toBeFocused()
  })
})

test('keeps the reason where the hover put it when Shift+Tab reaches the option from the next one', async ({ page, request }) => {
  await expectStaysAfter(page, request, async (recurring, once) => {
    await once.focus()
    await page.keyboard.press('Shift+Tab')
    await expect(recurring).toBeFocused()
  })
})

test('shows a reason again after the pointer leaves at its new place', async ({ page, request }) => {
  const { recurring } = await openHeldBackRecurring(page, request)
  await page.setViewportSize(SIZES[1])
  await page.keyboard.press('Tab')
  await hoverMiddleOf(page, recurring)
  const hoverPlace = await waitForRest(page)

  // The reason is still leaving the hover's place when focus brings it back, beside the option
  await page.mouse.move(1, 1)
  await recurring.focus()
  await nextFrame(page)
  const focusPlace = await waitForRest(page)
  expect(isAt(focusPlace, hoverPlace), 'the reason rests at its new place, not the hover\'s').toBe(false)
})

test.describe('on a touch screen', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })

  // A touch has no hover to keep, so a tap still places the reason beside the button, as it always did
  test('places the reason beside the button after a tap, off the finger', async ({ page }) => {
    await page.goto('/signup')
    await page.getByLabel('First name').fill('Test')
    await page.getByLabel('Email').fill('not-an-email')
    await page.getByLabel('Last name').fill('User')
    const submit = page.getByRole('button', { name: 'Sign up', exact: true })
    await expect(submit).toHaveAttribute('aria-disabled', 'true')
    await expect(page.getByText('Enter a valid email address', { exact: true })).toBeVisible()
    await readSettledBox(submit)

    await submit.tap({ force: true })
    const panel = await waitForRest(page)
    const button = (await submit.boundingBox())!
    expect(panel.y + panel.height <= button.y || panel.y >= button.y + button.height, 'the reason lies wholly above or below the button').toBe(true)
  })
})
