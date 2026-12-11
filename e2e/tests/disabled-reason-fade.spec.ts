import { expect, test, type Page } from '@playwright/test'

// Runs on desktop only: each test sets the one size it needs itself. The reason a greyed-out control gives
// rests beside the pointer, or beside the control when it is tabbed to, wherever it was last shown from, and
// is gone again once the pointer leaves

const FIX_FIELDS = 'Fix the fields with errors first'
const TOOLTIP = 'disabled-reason-tooltip'

type Card = { opacity: number; left: number; top: number; right: number; bottom: number }

/** Opens sign-up with a wrong email, which holds the Sign up button off for a reason */
async function openHeldOffSignUp(page: Page) {
  await page.goto('/signup')
  await page.getByLabel('First name').fill('Test')
  await page.getByLabel('Email').fill('not-an-email')
  await page.getByLabel('Last name').fill('User')
  const submit = page.getByRole('button', { name: 'Sign up', exact: true })
  // The error line settles the layout, so the button is measured where it stays
  await expect(page.getByText('Enter a valid email address', { exact: true })).toBeVisible()
  await expect(submit).toHaveAttribute('aria-disabled', 'true')
  // The fields above it can still be loading, which would move the button from under a pointer put on it
  let lastBox = ''
  await expect.poll(async () => {
    const box = JSON.stringify(await submit.boundingBox())
    const isSettled = box === lastBox
    lastBox = box
    return isSettled
  }, { intervals: [250] }).toBe(true)
  await page.mouse.move(0, 0)
  const tooltip = page.getByTestId(TOOLTIP).filter({ hasText: FIX_FIELDS })
  await expectGone(tooltip)
  return { submit, tooltip }
}

async function expectGone(tooltip: ReturnType<Page['getByTestId']>) {
  await expect.poll(() => tooltip.evaluateAll((nodes) => nodes.every((node) => getComputedStyle(node).opacity === '0'))).toBe(true)
}

/** The opacity and the box of the card the tooltip draws, or null while no tooltip holds text */
async function readCard(page: Page): Promise<Card | null> {
  return page.evaluate((testId) => {
    const wrapper = [...document.querySelectorAll(`[data-testid="${testId}"]`)].find((node) => node.textContent)
    const card = wrapper?.firstElementChild
    if (!wrapper || !card) return null
    const box = card.getBoundingClientRect()
    return { opacity: Number(getComputedStyle(wrapper).opacity), left: box.left, top: box.top, right: box.right, bottom: box.bottom }
  }, TOOLTIP)
}

/** The card once it is fully drawn and has kept its place across two reads */
async function readShown(page: Page): Promise<Card> {
  let last: Card | null = null
  await expect.poll(async () => {
    const now = await readCard(page)
    const isResting = now !== null && now.opacity === 1 && JSON.stringify(now) === JSON.stringify(last)
    last = now
    return isResting
  }, { intervals: [100] }).toBe(true)
  return last!
}

test('shows at the pointer on the first show, follows it, and is gone on leaving', async ({ page }) => {
  const { submit, tooltip } = await openHeldOffSignUp(page)
  const box = (await submit.boundingBox())!
  const pointer = { x: box.x + box.width / 2, y: box.y + box.height / 2 }

  await page.mouse.move(pointer.x, pointer.y)
  const shown = await readShown(page)
  // Beside the pointer: the card rests left of it and above it
  expect(shown.right).toBeLessThanOrEqual(pointer.x)
  expect(shown.bottom).toBeLessThanOrEqual(pointer.y)

  // Following: the card keeps its distance from the pointer as it moves along the button
  await page.mouse.move(pointer.x - 40, pointer.y)
  await expect.poll(async () => Math.round((await readCard(page))!.left - shown.left)).toBe(-40)

  await page.mouse.move(0, 0)
  await expectGone(tooltip)
})

test('shows at the new pointer position when shown again from another place', async ({ page }) => {
  const { submit, tooltip } = await openHeldOffSignUp(page)
  const box = (await submit.boundingBox())!

  const first = { x: box.x + box.width - 14, y: box.y + box.height / 2 }
  await page.mouse.move(first.x, first.y)
  const firstShown = await readShown(page)
  await page.mouse.move(0, 0)
  await expectGone(tooltip)

  const second = { x: box.x + 14, y: box.y + box.height / 2 }
  await page.mouse.move(second.x, second.y)
  const secondShown = await readShown(page)
  expect(secondShown.left, 'the card moved with the pointer').toBeLessThan(firstShown.left)
  expect(secondShown.right).toBeLessThanOrEqual(second.x)
  expect(secondShown.bottom).toBeLessThanOrEqual(second.y)
})

test('shows inside the window when the pointer rests at its edge', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { submit } = await openHeldOffSignUp(page)
  const box = (await submit.boundingBox())!

  await page.mouse.move(box.x + 14, box.y + box.height / 2)
  const shown = await readShown(page)
  expect(shown.left).toBeGreaterThanOrEqual(0)
  expect(shown.right).toBeLessThanOrEqual(390)
})

test('shows beside the control when it is tabbed to', async ({ page }) => {
  const { submit } = await openHeldOffSignUp(page)

  await page.getByLabel('Last name').press('Tab')
  for (let presses = 0; presses < 10 && !(await submit.evaluate((node) => node === document.activeElement)); presses += 1) {
    await page.keyboard.press('Tab')
  }
  await expect(submit).toBeFocused()
  const shown = await readShown(page)

  // Beside the control, not over it
  const control = (await submit.boundingBox())!
  const overlapsControl = shown.left < control.x + control.width && shown.right > control.x && shown.top < control.y + control.height && shown.bottom > control.y
  expect(overlapsControl).toBe(false)
})

test('appears with no transition under reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { submit, tooltip } = await openHeldOffSignUp(page)
  const box = (await submit.boundingBox())!

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await readShown(page)
  await expect.poll(() => tooltip.evaluateAll((nodes) => nodes.every((node) => getComputedStyle(node).transitionDuration === '0s'))).toBe(true)
})
